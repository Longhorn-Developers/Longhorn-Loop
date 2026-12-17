// Export Roster (LOOP-381 client; server LOOP-374).
//
// Figma: "Org Console · Export Roster" 10463:41064. Cancel + title; 24, "Who
// to include" (16pt label, 12, the 38pt segmented control); 24, "Columns" /
// "N fields" over a grouped card of 50pt checkbox rows (22pt box at 16, the
// 16pt label at 50); 24, "File format"; 24, the 13pt note; 24, the 45pt
// "Export N members" button. Opened from the Overview's Export roster quick
// action.
//
// Calls that are not obvious from the markup:
//
// 1. FORMATS. CSV, Excel and PDF, the frame's three segments (LOOP-384; the
//    server writes all three from the same rows). CSV stays the default: it
//    opens everywhere, including the Google Sheets import officers already
//    use. The format picks the file extension and the MIME type handed to the
//    share sheet (EXPORT_MIME), which is what makes iOS offer Numbers / Excel
//    for .xlsx and Preview / Books for .pdf.
//
// 2. NO EID. The frame's first column is "Name and UT EID"; Loop does not
//    store EIDs, so the column is Name and the file's identifier is the UT
//    email (shared/rosterExport EXPORT_COLUMN_HEADERS).
//
// 3. ADMIN ONLY. The route 403s editors, so for them the button is disabled
//    and the note says why, read off the console header's `role` (the same
//    cache entry the console shell holds). The server re-checks regardless.
//
// 4. THE FILE goes through lib/fileDownload: fetched with the auth header,
//    written to the cache and handed to the share sheet (native), or a browser
//    download (web). It is binary-safe for xlsx / pdf: native writes the
//    response's bytes (arrayBuffer -> Uint8Array, never text), web saves the
//    response Blob as-is. The name is exportFileName with the format's
//    extension, the same slug the server puts in Content-Disposition.

import {
  ConsoleButton,
  ConsoleCancelHeader,
  ConsoleCheckbox,
  ConsoleGroup,
  ConsoleSectionHead,
  SegmentedControl,
} from '@/app/components/org/console/ConsoleUi';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import type { MembershipsResponse } from '@/app/components/org/console/consoleTypes';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { downloadAndShare } from '@/app/lib/fileDownload';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { org as orgKeys } from '@/app/lib/queryKeys';
import ShareIcon from '@/assets/images/share.svg';
import { chicagoYmd } from '@/shared/orgInsights';
import {
  EXPORT_COLUMNS,
  EXPORT_MIME,
  type ExportColumn,
  type ExportFormat,
  type ExportWho,
  exportFileName,
} from '@/shared/rosterExport';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const WHO: { key: ExportWho; label: string }[] = [
  { key: 'all', label: 'All members' },
  { key: 'active', label: 'Active' },
  { key: 'officers', label: 'Officers' },
];

const FORMATS: { key: ExportFormat; label: string }[] = [
  { key: 'csv', label: 'CSV' },
  { key: 'xlsx', label: 'Excel' },
  { key: 'pdf', label: 'PDF' },
];

const COLUMN_LABELS: Record<ExportColumn, string> = {
  name: 'Name',
  email: 'UT email',
  major_year: 'Major and year',
  status: 'Membership status',
  points_tier: 'Points and tier',
  events_attended: 'Events attended',
};

/** The frame's default: the first four on, points and attendance off. */
const DEFAULT_COLUMNS: ExportColumn[] = ['name', 'email', 'major_year', 'status'];

export default function ExportRosterScreen() {
  const router = useRouter();
  const tabBarOverlap = useTabBarOverlap();
  const params = useLocalSearchParams<{ id: string }>();
  const orgId = Number(params.id);
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const enabled = !!token && Number.isFinite(orgId);

  const [who, setWho] = useState<ExportWho>('all');
  const [columns, setColumns] = useState<ExportColumn[]>(DEFAULT_COLUMNS);
  const [format, setFormat] = useState<ExportFormat>('csv');
  const [error, setError] = useState<string | null>(null);

  // Note 3: the console shell's header entry (org name + role).
  const header = useQuery({
    queryKey: orgKeys.detail(orgId),
    queryFn: () =>
      api.get<{ org: { name: string }; role: 'admin' | 'editor' }>(`/orgs/${orgId}`, { token }),
    enabled,
  });
  // The roster counts for the button label; the People tab's own entry.
  const roster = useQuery({
    queryKey: orgKeys.memberships(orgId),
    queryFn: () => api.get<MembershipsResponse>(`/orgs/${orgId}/memberships`, { token }),
    enabled,
  });
  const officers = useQuery({
    queryKey: orgKeys.members(orgId),
    queryFn: () => api.get<{ members: unknown[] }>(`/orgs/${orgId}/members`, { token }),
    enabled,
  });

  const isAdmin = header.data?.role === 'admin';
  const count =
    who === 'officers'
      ? officers.data?.members.length
      : who === 'active'
        ? roster.data?.counts.active
        : roster.data?.counts.all;
  const noun = who === 'officers' ? 'officer' : 'member';

  const toggle = (column: ExportColumn) =>
    setColumns((current) =>
      current.includes(column) ? current.filter((c) => c !== column) : [...current, column],
    );

  const exportRoster = useMutation({
    mutationFn: () => {
      // File order is fixed server-side; sending them in EXPORT_COLUMNS order
      // just keeps the URL stable for the same choice.
      const cols = EXPORT_COLUMNS.filter((c) => columns.includes(c)).join(',');
      return downloadAndShare({
        path: `/orgs/${orgId}/export?who=${who}&cols=${cols}&format=${format}`,
        token,
        fileName: exportFileName(header.data?.org.name ?? 'org', chicagoYmd(new Date()), format),
        mimeType: EXPORT_MIME[format],
      });
    },
    onMutate: () => setError(null),
    onError: (err) => setError(describeError(err, 'Could not export the roster.')),
  });

  const canExport = isAdmin && columns.length > 0 && !exportRoster.isPending;

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <ScrollView
        className="flex-1"
        contentContainerStyle={{
          gap: 24,
          paddingHorizontal: 20,
          paddingTop: 16,
          // Clear of the floating tab bar: this screen is pushed inside a tab now.
          paddingBottom: 40 + tabBarOverlap,
        }}
      >
        <ConsoleCancelHeader title="Export Roster" onCancel={() => router.back()} />

        <View className="gap-[12px]">
          <ConsoleSectionHead title="Who to include" />
          <SegmentedControl segments={WHO} value={who} onChange={setWho} />
        </View>

        {/* Note 2. */}
        <View className="gap-[12px]">
          <ConsoleSectionHead
            title="Columns"
            caption={`${columns.length} field${columns.length === 1 ? '' : 's'}`}
          />
          <ConsoleGroup>
            {EXPORT_COLUMNS.map((column) => {
              const checked = columns.includes(column);
              return (
                <Pressable
                  key={column}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked }}
                  accessibilityLabel={COLUMN_LABELS[column]}
                  onPress={() => toggle(column)}
                  className="min-h-[50px] flex-row items-center gap-[12px] px-[16px]"
                >
                  <ConsoleCheckbox checked={checked} />
                  <Text className="font-roboto text-[16px] leading-[19px] text-lhlInk">
                    {COLUMN_LABELS[column]}
                  </Text>
                </Pressable>
              );
            })}
          </ConsoleGroup>
        </View>

        {/* Note 1. */}
        <View className="gap-[12px]">
          <ConsoleSectionHead title="File format" />
          <SegmentedControl segments={FORMATS} value={format} onChange={setFormat} />
        </View>

        <Text className="font-roboto text-[13px] leading-[16px] text-lhlSecondaryTextGrey">
          {header.data && !isAdmin
            ? 'Only admins can export the roster. Ask your org’s admin for a copy.'
            : 'Only officers can export. Member emails are never shown to other members.'}
        </Text>

        <View className="gap-[8px]">
          {error ? (
            <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
              {error}
            </Text>
          ) : null}
          <View className="flex-row">
            <ConsoleButton
              label={
                exportRoster.isPending
                  ? 'Exporting…'
                  : count === undefined
                    ? 'Export'
                    : `Export ${count} ${noun}${count === 1 ? '' : 's'}`
              }
              variant="primary"
              size="large"
              disabled={!canExport}
              icon={<ShareIcon width={16} height={18} color="#FFFFFF" />}
              onPress={() => exportRoster.mutate()}
            />
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
