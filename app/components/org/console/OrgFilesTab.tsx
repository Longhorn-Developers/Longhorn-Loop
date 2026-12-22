// Files tab of the org console (LOOP-371, parent LOOP-359).
//
// Figma: "Org Console · Files" 10463:42321. Top to bottom, 24pt apart: a 38pt
// search field, All / Slides / PDFs / Forms chips, the 109pt "Upload a file"
// card, the "Library · N files" head with "Recent", and the file rows (62pt,
// 12pt apart: a 40pt type badge, name over "Updated 2d ago · 4.1 MB", and an
// audience pill).
//
// Calls that are not obvious from the markup:
//
// 1. ONE ENDPOINT, TWO SCREENS. GET /orgs/:orgId/files filters by the
//    viewer's audience server-side (officers see all; members public +
//    members; everyone else public). The org page's Files section reads the
//    same route (OrgFilesSection below), so "files show on the org page,
//    filtered by audience" (the brief's default) needs nothing client-side.
//
// 2. OPENING A FILE needs the Authorization header -- the download route
//    re-checks the audience on every request -- so it goes through
//    lib/fileDownload (fetch with auth, then the share sheet / a browser
//    download), never Linking.openURL.
//
// 3. THE ROW MENU. The frame draws no menu glyph, so for the team (admins and
//    editors, `can_manage`) a row opens a sheet: Open, Rename, Who can see
//    it, Delete. For everyone else the row just opens the file.
//
// 4. UPLOAD picks with expo-document-picker, then asks for the three things
//    the picker cannot know: the display name (prefilled from the file
//    name), the audience (default Members, the server's default too) and the
//    chip it files under (default from the MIME type, which is how a PDF can
//    be filed under Forms). 25 MB and the type allowlist are checked here
//    only to fail fast; the server is the authority (VALIDATION_ERROR).
//
// 5. "Recent" is a caption, not a control: the route orders by upload time,
//    newest first, and has no other sort.

import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import {
  ConsoleButton,
  ConsoleChip,
  ConsoleEmptyState,
  Pill,
} from '@/app/components/org/console/ConsoleUi';
import { parseServerDate } from '@/app/components/org/console/eventTiming';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { downloadAndShare } from '@/app/lib/fileDownload';
import { appendDocumentFile } from '@/app/lib/imageForm';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import ImagePlusIcon from '@/assets/images/image-plus.svg';
import {
  defaultFileKind,
  type FileAudience,
  type FileKind,
  MAX_ORG_FILE_BYTES,
  MAX_ORG_FILE_NAME,
  resolveOrgFileMime,
} from '@/shared/orgFiles';
import { formatPostAge } from '@/shared/orgPosts';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as DocumentPicker from 'expo-document-picker';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';

/** One row of GET /orgs/:orgId/files (LOOP-364). */
export interface OrgFile {
  id: number;
  name: string;
  mime: string;
  size_bytes: number;
  kind: FileKind;
  audience: FileAudience;
  created_at: string;
  updated_at: string;
  /** API path; fetch with the Authorization header (note 2). */
  download_url: string;
  /** Team viewers only. */
  uploaded_by?: { id: number; name: string } | null;
}

export interface OrgFilesResponse {
  files: OrgFile[];
  counts: Record<'all' | FileKind, number>;
  viewer_audience: 'officer' | 'member' | 'public';
  can_manage: boolean;
}

type KindFilter = 'all' | FileKind;

/** The frame's four chips. "Other" files still list under All. */
const KIND_FILTERS: { key: KindFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'slides', label: 'Slides' },
  { key: 'pdf', label: 'PDFs' },
  { key: 'form', label: 'Forms' },
];

const KIND_OPTIONS: { key: FileKind; label: string }[] = [
  { key: 'slides', label: 'Slides' },
  { key: 'pdf', label: 'PDF' },
  { key: 'form', label: 'Form' },
  { key: 'other', label: 'Other' },
];

export const AUDIENCE_OPTIONS: { key: FileAudience; label: string }[] = [
  { key: 'public', label: 'Public' },
  { key: 'members', label: 'Members' },
  { key: 'officers', label: 'Officers' },
];

const AUDIENCE_LABEL: Record<FileAudience, string> = {
  public: 'Public',
  members: 'Members',
  officers: 'Officers',
};

/**
 * The 40pt badge's 12pt label: FORM for anything filed under Forms (the
 * frame's Travel Waiver is a PDF filed as a form), else the format.
 */
export function fileBadgeLabel(file: Pick<OrgFile, 'kind' | 'mime' | 'name'>): string {
  if (file.kind === 'form') return 'FORM';
  const mime = file.mime;
  if (mime === 'application/pdf') return 'PDF';
  if (mime.includes('powerpoint') || mime.includes('presentation')) return 'PPT';
  if (mime.includes('keynote')) return 'KEY';
  if (mime.includes('word')) return 'DOC';
  if (mime.includes('excel') || mime.includes('spreadsheet')) return 'XLS';
  if (mime === 'text/csv') return 'CSV';
  if (mime.startsWith('image/')) return 'IMG';
  return file.name.match(/\.([a-z0-9]{1,4})$/i)?.[1].toUpperCase() ?? 'FILE';
}

/** "4.1 MB", "220 KB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * "Updated 2d ago · 4.1 MB" / "Updated Nov 3 · 1.2 MB". formatPostAge gives
 * "5m" / "3h" / "2d" inside a week and a date after, so "ago" is added only
 * to the relative forms.
 */
export function fileMeta(file: Pick<OrgFile, 'updated_at' | 'size_bytes'>): string {
  const updated = parseServerDate(file.updated_at);
  const age = updated ? formatPostAge(updated.toISOString()) : '';
  const when = !age ? '' : age === 'now' ? 'just now' : /^\d+[mhd]$/.test(age) ? `${age} ago` : age;
  return [when ? `Updated ${when}` : null, formatBytes(file.size_bytes)]
    .filter(Boolean)
    .join(' · ');
}

/** Public and Members on light orange, Officers on the warm grey (10463:42379 / 42403). */
export function AudiencePill({ audience }: { audience: FileAudience }) {
  return (
    <Pill label={AUDIENCE_LABEL[audience]} tone={audience === 'officers' ? 'neutral' : 'tint'} />
  );
}

/**
 * File row 10463:42373: 62pt white card (12 radius, 1pt beige edge), 12pt
 * inset, a 40pt light-orange badge, 12 to the 16pt Medium name over the 13pt
 * meta line, the audience pill at the right.
 */
export function FileRow({
  file,
  onPress,
  showAudience = true,
  busy = false,
}: {
  file: OrgFile;
  onPress: () => void;
  showAudience?: boolean;
  busy?: boolean;
}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${file.name}, ${fileMeta(file)}, ${AUDIENCE_LABEL[file.audience]}`}
      onPress={onPress}
      disabled={busy}
      className="min-h-[62px] flex-row items-center gap-[12px] rounded-[12px] border border-lhlBorderSoft bg-lhlSurface px-[12px]"
      style={elevation.card}
    >
      <View className="h-[40px] w-[40px] items-center justify-center rounded-[8px] bg-lhlBrandTint">
        <Text className="font-roboto-semibold text-[12px] leading-[14px] text-lhlAccent">
          {fileBadgeLabel(file)}
        </Text>
      </View>
      <View className="flex-1 gap-[2px]">
        <Text
          numberOfLines={1}
          className="font-roboto-medium text-[16px] leading-[19px] text-lhlInk"
        >
          {file.name}
        </Text>
        <Text
          numberOfLines={1}
          className="font-roboto text-[13px] leading-[16px] text-lhlSecondaryTextGrey"
        >
          {fileMeta(file)}
        </Text>
      </View>
      {busy ? (
        <ActivityIndicator color={colors.brand} />
      ) : showAudience ? (
        <AudiencePill audience={file.audience} />
      ) : null}
    </Pressable>
  );
}

/** Note 2: open (download + share) one file, tracking which row is busy. */
export function useOpenOrgFile(token: string | null) {
  const [openingId, setOpeningId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = async (file: OrgFile) => {
    setError(null);
    setOpeningId(file.id);
    try {
      await downloadAndShare({
        path: file.download_url,
        token,
        fileName: file.name.includes('.')
          ? file.name
          : `${file.name}.${fileBadgeLabel(file).toLowerCase()}`,
        mimeType: file.mime,
      });
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 404
          ? 'That file is no longer available.'
          : 'Could not open that file. Please try again.',
      );
    } finally {
      setOpeningId(null);
    }
  };
  return { open, openingId, error };
}

interface PickedDoc {
  uri: string;
  name: string;
  mimeType: string | null;
  size?: number;
  file?: Blob;
}

/** The display name for a picked file: its name without the extension. */
function baseName(name: string): string {
  return name.replace(/\.[a-z0-9]{1,5}$/i, '').slice(0, MAX_ORG_FILE_NAME);
}

export default function OrgFilesTab({ orgId, token }: { orgId: number; token: string | null }) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const enabled = !!token && Number.isFinite(orgId);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [kind, setKind] = useState<KindFilter>('all');
  const opener = useOpenOrgFile(token);

  // Row sheet (note 3): the file, and which step of the sheet is showing.
  const [menuFor, setMenuFor] = useState<OrgFile | null>(null);
  const [step, setStep] = useState<'menu' | 'rename' | 'audience' | 'delete'>('menu');
  const [renameTo, setRenameTo] = useState('');
  const [sheetError, setSheetError] = useState<string | null>(null);

  // Upload sheet (note 4).
  const [picked, setPicked] = useState<PickedDoc | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [uploadAudience, setUploadAudience] = useState<FileAudience>('members');
  const [uploadKind, setUploadKind] = useState<FileKind>('other');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const params: Record<string, string> = {};
  if (kind !== 'all') params.kind = kind;
  if (debounced) params.q = debounced;
  const qs = new URLSearchParams(params).toString();

  const library = useQuery({
    queryKey: orgKeys.files(orgId, params),
    queryFn: () =>
      api.get<OrgFilesResponse>(`/orgs/${orgId}/files${qs ? `?${qs}` : ''}`, { token }),
    enabled,
    placeholderData: keepPreviousData,
  });
  const files = library.data?.files ?? [];
  const canManage = library.data?.can_manage ?? false;
  const total = library.data?.counts.all ?? 0;

  const invalidate = () => queryClient.invalidateQueries({ queryKey: orgKeys.filesAll(orgId) });

  const closeMenu = () => {
    setMenuFor(null);
    setStep('menu');
    setSheetError(null);
  };

  const update = useMutation({
    mutationFn: ({
      file,
      body,
    }: {
      file: OrgFile;
      body: { name?: string; audience?: FileAudience };
    }) => api.patch(`/orgs/${orgId}/files/${file.id}`, { token, body }),
    onMutate: () => setSheetError(null),
    onSuccess: () => {
      invalidate();
      closeMenu();
    },
    onError: (err) => setSheetError(describeError(err, 'Could not save that change.')),
  });

  const remove = useMutation({
    mutationFn: (file: OrgFile) => api.delete(`/orgs/${orgId}/files/${file.id}`, { token }),
    onMutate: () => setSheetError(null),
    onSuccess: (_data, file) => {
      invalidate();
      setNotice(`“${file.name}” was deleted.`);
      closeMenu();
    },
    onError: (err) => setSheetError(describeError(err, 'Could not delete that file.')),
  });

  const upload = useMutation({
    mutationFn: async (doc: PickedDoc) => {
      const form = new FormData();
      await appendDocumentFile(form, 'file', doc);
      form.append('name', uploadName.trim() || baseName(doc.name));
      form.append('audience', uploadAudience);
      form.append('kind', uploadKind);
      return api.postForm<{ file: OrgFile }>(`/orgs/${orgId}/files`, form, { token });
    },
    onMutate: () => setUploadError(null),
    onSuccess: ({ file }) => {
      invalidate();
      setPicked(null);
      setNotice(`“${file.name}” was uploaded.`);
    },
    onError: (err) => {
      const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
      const fields = (body?.fields ?? {}) as Record<string, string>;
      setUploadError(
        body?.error === 'STORAGE_UNAVAILABLE'
          ? 'File storage is unavailable right now. Try again later.'
          : fields.file
            ? 'That file type or size isn’t supported (up to 25 MB: slides, PDFs, docs, sheets, images).'
            : fields.name
              ? 'Give the file a name.'
              : describeError(err, 'Could not upload that file.'),
      );
    },
  });

  const pickFile = async () => {
    setNotice(null);
    const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    const doc: PickedDoc = {
      uri: asset.uri,
      name: asset.name,
      mimeType: asset.mimeType ?? null,
      size: asset.size,
      file: asset.file,
    };
    const mime = resolveOrgFileMime(doc.mimeType, doc.name);
    setUploadName(baseName(doc.name));
    setUploadAudience('members');
    setUploadKind(mime ? defaultFileKind(mime) : 'other');
    setUploadError(
      !mime
        ? 'That file type isn’t supported. Try a PDF, slides, a doc, a sheet or an image.'
        : doc.size !== undefined && doc.size > MAX_ORG_FILE_BYTES
          ? 'That file is over 25 MB.'
          : null,
    );
    setPicked(doc);
  };

  const uploadBlocked =
    !picked ||
    !resolveOrgFileMime(picked.mimeType, picked.name) ||
    (picked.size !== undefined && picked.size > MAX_ORG_FILE_BYTES);

  const busy = update.isPending || remove.isPending;

  return (
    <View className="gap-[24px]">
      {/* Search 10463:42354: 38pt field, 12pt inset + 1pt edge, 13pt text. */}
      <View className="h-[38px] justify-center rounded-[8px] border border-lhlBorderSoft bg-lhlSurface px-[12px]">
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search files"
          placeholderTextColor={colors.inkSecondary}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="Search files"
          className="font-roboto p-0 text-[13px] text-lhlInk"
        />
      </View>

      <View accessibilityRole="tablist" className="flex-row flex-wrap items-start gap-[8px]">
        {KIND_FILTERS.map(({ key, label }) => (
          <ConsoleChip
            key={key}
            label={label}
            selected={kind === key}
            accessibilityRole="tab"
            onPress={() => setKind(key)}
          />
        ))}
      </View>

      {/* Upload 10463:42365: 24pt glyph, 8, 16pt SemiBold orange title, 8,
          13pt caption; 16pt padding. Team only -- POST is admin or editor. */}
      {canManage ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Upload a file"
          onPress={() => void pickFile()}
          className="items-center gap-[8px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
          style={elevation.card}
        >
          <ImagePlusIcon width={24} height={24} color={colors.accent} />
          <Text className="font-roboto-semibold text-[16px] leading-[19px] text-lhlAccent">
            Upload a file
          </Text>
          <Text className="font-roboto text-[13px] leading-[16px] text-lhlSecondaryTextGrey">
            Slides, PDFs, forms and more · up to 25 MB
          </Text>
        </Pressable>
      ) : null}

      {notice ? (
        <Text className="font-roboto text-center text-[12px] text-lhlSageText">{notice}</Text>
      ) : null}
      {opener.error ? (
        <Text className="font-roboto text-center text-[12px] text-lhlDestructiveRed">
          {opener.error}
        </Text>
      ) : null}

      <View className="gap-[24px]">
        <View className="flex-row items-center justify-between">
          <Text className="font-roboto-semibold text-[16px] leading-[19px] text-lhlInk">
            Library · {total} file{total === 1 ? '' : 's'}
          </Text>
          <Text className="font-roboto text-[13px] text-lhlSecondaryTextGrey">Recent</Text>
        </View>

        {library.isLoading ? (
          <ActivityIndicator color={colors.brand} />
        ) : library.isError ? (
          <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
            {describeError(library.error, 'Could not load files.')}
          </Text>
        ) : files.length === 0 ? (
          <ConsoleEmptyState
            title={total === 0 ? 'No files yet' : 'No files match'}
            body={
              total === 0
                ? 'Share slides, forms and documents with your members from here.'
                : debounced
                  ? `No file matches “${debounced}”.`
                  : 'Nothing filed under this type yet.'
            }
          />
        ) : (
          <View className="gap-[12px]">
            {files.map((file) => (
              <FileRow
                key={file.id}
                file={file}
                busy={opener.openingId === file.id}
                onPress={() => {
                  if (!canManage) {
                    void opener.open(file);
                    return;
                  }
                  setNotice(null);
                  setStep('menu');
                  setSheetError(null);
                  setRenameTo(file.name);
                  setMenuFor(file);
                }}
              />
            ))}
          </View>
        )}
      </View>

      {/* Row sheet (note 3). */}
      <ProfileModal
        visible={menuFor !== null}
        onDismiss={() => !busy && closeMenu()}
        wide
        title={
          step === 'rename'
            ? 'Rename file'
            : step === 'audience'
              ? 'Who can see it'
              : step === 'delete'
                ? `Delete “${menuFor?.name ?? ''}”?`
                : (menuFor?.name ?? '')
        }
        body={
          step === 'delete'
            ? 'It disappears from the library and the org page. Updates that attached it keep their text.'
            : step === 'audience'
              ? 'Public files also show on your org page to anyone.'
              : step === 'menu' && menuFor
                ? `${fileMeta(menuFor)}${menuFor.uploaded_by ? ` · by ${menuFor.uploaded_by.name}` : ''}`
                : undefined
        }
        actions={
          step === 'menu' ? (
            <ModalAction label="Close" variant="outline" onPress={closeMenu} />
          ) : step === 'delete' ? (
            <>
              <ModalAction
                label="Cancel"
                variant="outline"
                disabled={busy}
                onPress={() => setStep('menu')}
              />
              <ModalAction
                label={remove.isPending ? 'Deleting…' : 'Delete'}
                variant="destructive"
                disabled={busy}
                onPress={() => menuFor && remove.mutate(menuFor)}
              />
            </>
          ) : step === 'rename' ? (
            <>
              <ModalAction
                label="Cancel"
                variant="outline"
                disabled={busy}
                onPress={() => setStep('menu')}
              />
              <ModalAction
                label={update.isPending ? 'Saving…' : 'Save'}
                variant="brand"
                disabled={busy || !renameTo.trim() || renameTo.trim() === menuFor?.name}
                onPress={() =>
                  menuFor && update.mutate({ file: menuFor, body: { name: renameTo.trim() } })
                }
              />
            </>
          ) : (
            <ModalAction
              label="Cancel"
              variant="outline"
              disabled={busy}
              onPress={() => setStep('menu')}
            />
          )
        }
      >
        {step === 'menu' && menuFor ? (
          <View className="gap-[8px]">
            <ConsoleButton
              label="Open"
              variant="primary"
              grow={false}
              onPress={() => {
                const file = menuFor;
                closeMenu();
                void opener.open(file);
              }}
            />
            <ConsoleButton label="Rename" grow={false} onPress={() => setStep('rename')} />
            <ConsoleButton
              label={`Who can see it · ${AUDIENCE_LABEL[menuFor.audience]}`}
              grow={false}
              onPress={() => setStep('audience')}
            />
            <ConsoleButton
              label="Delete"
              variant="destructive"
              grow={false}
              onPress={() => setStep('delete')}
            />
          </View>
        ) : null}
        {step === 'rename' ? (
          <View className="h-[42px] justify-center rounded-[8px] border border-lhlBorderSoft bg-lhlSurface px-[12px]">
            <TextInput
              value={renameTo}
              onChangeText={setRenameTo}
              maxLength={MAX_ORG_FILE_NAME}
              autoFocus
              accessibilityLabel="File name"
              placeholderTextColor={colors.inkSecondary}
              className="font-roboto p-0 text-[14px] text-lhlInk"
            />
          </View>
        ) : null}
        {step === 'audience' && menuFor ? (
          <View className="flex-row flex-wrap justify-center gap-[8px]">
            {AUDIENCE_OPTIONS.map(({ key, label }) => (
              <ConsoleChip
                key={key}
                label={label}
                accessibilityRole="radio"
                selected={menuFor.audience === key}
                disabled={busy}
                onPress={() =>
                  key !== menuFor.audience &&
                  update.mutate({ file: menuFor, body: { audience: key } })
                }
              />
            ))}
          </View>
        ) : null}
        {sheetError ? (
          <Text className="font-roboto mt-[8px] text-center text-[12px] text-lhlDestructiveRed">
            {sheetError}
          </Text>
        ) : null}
      </ProfileModal>

      {/* Upload sheet (note 4). */}
      <ProfileModal
        visible={picked !== null}
        onDismiss={() => !upload.isPending && setPicked(null)}
        dismissOnBackdropPress={false}
        wide
        title="Upload a file"
        body={
          picked
            ? `${picked.name}${picked.size !== undefined ? ` · ${formatBytes(picked.size)}` : ''}`
            : undefined
        }
        actions={
          <>
            <ModalAction
              label="Cancel"
              variant="outline"
              disabled={upload.isPending}
              onPress={() => setPicked(null)}
            />
            <ModalAction
              label={upload.isPending ? 'Uploading…' : 'Upload'}
              variant="brand"
              disabled={upload.isPending || uploadBlocked}
              onPress={() => picked && upload.mutate(picked)}
            />
          </>
        }
      >
        <View className="gap-[12px]">
          <View className="h-[42px] justify-center rounded-[8px] border border-lhlBorderSoft bg-lhlSurface px-[12px]">
            <TextInput
              value={uploadName}
              onChangeText={setUploadName}
              maxLength={MAX_ORG_FILE_NAME}
              placeholder="File name"
              placeholderTextColor={colors.inkSecondary}
              accessibilityLabel="File name"
              className="font-roboto p-0 text-[14px] text-lhlInk"
            />
          </View>
          <Text className="font-roboto-medium text-[13px] text-lhlInk">Who can see it</Text>
          <View className="flex-row flex-wrap gap-[8px]">
            {AUDIENCE_OPTIONS.map(({ key, label }) => (
              <ConsoleChip
                key={key}
                label={label}
                accessibilityRole="radio"
                selected={uploadAudience === key}
                onPress={() => setUploadAudience(key)}
              />
            ))}
          </View>
          <Text className="font-roboto-medium text-[13px] text-lhlInk">Type</Text>
          <View className="flex-row flex-wrap gap-[8px]">
            {KIND_OPTIONS.map(({ key, label }) => (
              <ConsoleChip
                key={key}
                label={label}
                accessibilityRole="radio"
                selected={uploadKind === key}
                onPress={() => setUploadKind(key)}
              />
            ))}
          </View>
          {uploadError ? (
            <Text className="font-roboto text-center text-[12px] text-lhlDestructiveRed">
              {uploadError}
            </Text>
          ) : null}
        </View>
      </ProfileModal>
    </View>
  );
}

/**
 * The org page's Files section (note 1): the same rows, read-only, opening on
 * tap. Hidden entirely when the viewer can see no files, so an org without a
 * library does not grow an empty heading. The route is auth-optional:
 * signed out, it returns the public files, under their own key so signing in
 * does not show the public list from cache.
 */
export function OrgFilesSection({
  orgId,
  token,
  className,
}: {
  orgId: number;
  token: string | null;
  /** Spacing from the block above; on the section so an empty org leaves no gap. */
  className?: string;
}) {
  const opener = useOpenOrgFile(token);
  const files = useQuery({
    queryKey: orgKeys.files(orgId, token ? {} : { viewer: 'public' }),
    queryFn: () => api.get<OrgFilesResponse>(`/orgs/${orgId}/files`, { token }),
    enabled: Number.isFinite(orgId),
  });
  const rows = files.data?.files ?? [];
  if (rows.length === 0) return null;
  return (
    <View className={`gap-[12px] ${className ?? ''}`}>
      <Text className="font-roboto-semibold text-[16px] leading-[19px] text-lhlInk">
        Files · {rows.length}
      </Text>
      {opener.error ? (
        <Text className="font-roboto text-[12px] text-lhlDestructiveRed">{opener.error}</Text>
      ) : null}
      {rows.map((file) => (
        <FileRow
          key={file.id}
          file={file}
          busy={opener.openingId === file.id}
          onPress={() => void opener.open(file)}
        />
      ))}
    </View>
  );
}
