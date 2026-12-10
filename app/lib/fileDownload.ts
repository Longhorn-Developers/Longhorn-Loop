// Opening an authenticated download (LOOP-371 org files, LOOP-381 roster
// export).
//
// WHY NOT Linking.openURL. Both routes need the Authorization header: org
// files re-check their audience on every download, and the roster export is
// admin-only. A browser or the OS opening the URL sends no header, so the
// bytes are fetched here, with it, and only then handed over:
//
//   native  write into the cache directory (expo-file-system), then the
//           share sheet (expo-sharing) -- which is also where "Open in Files /
//           Preview / Keynote" lives on both platforms, so one path covers
//           "open" and "send to someone".
//   web     fetch into a Blob and click a temporary <a download>, the normal
//           browser download. No share sheet on web.
//
// The cache is the right home: these are copies of something the server
// keeps, and the OS may evict them. An existing copy is replaced, so opening
// the same file twice gets the current bytes rather than failing on the name.

import { API_BASE_URL } from '@/app/config/api';
import { ApiError } from '@/app/lib/api';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

/** Characters iOS / Android file names reject, plus path separators. */
function safeFileName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim();
  return cleaned || 'download';
}

function webSave(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked on the next tick: revoking synchronously cancels the download in
  // some browsers before it has started reading the blob.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function shareNative(file: File, mimeType: string | undefined, title: string) {
  if (!(await Sharing.isAvailableAsync())) throw new Error('SHARING_UNAVAILABLE');
  await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: title });
}

/**
 * GET an API path with the bearer token and give the result to the user:
 * the share sheet on native, a browser download on web. Throws ApiError for a
 * non-2xx response (404 FILE_NOT_FOUND when the audience changed under you,
 * 403 FORBIDDEN for an editor exporting the roster), with the parsed body.
 *
 * fetch + write rather than File.downloadFileAsync: the download task does not
 * surface the error body, and the callers need the error code to say why.
 * Org files cap at 25 MB, so holding one in memory for a moment is fine.
 */
export async function downloadAndShare({
  path,
  token,
  fileName,
  mimeType,
}: {
  /** API path, e.g. a file's `download_url`. */
  path: string;
  token: string | null;
  fileName: string;
  mimeType?: string;
}): Promise<void> {
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const name = safeFileName(fileName);

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, { headers });
  } catch (err) {
    throw new ApiError(0, err, 'Network request failed.');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(res.status, body, `HTTP ${res.status}`);
  }

  if (Platform.OS === 'web') {
    webSave(await res.blob(), name);
    return;
  }

  const file = new File(Paths.cache, name);
  if (file.exists) file.delete();
  await file.write(new Uint8Array(await res.arrayBuffer()));
  await shareNative(file, mimeType, name);
}
