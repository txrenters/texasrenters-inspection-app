import * as ImagePicker from 'expo-image-picker';

import { downscaleForUpload } from './downscale';

/**
 * One photograph from the phone's camera, brought down to the size the app
 * sends (2026-12-28), as a task's is: it is proof of the work, so it is taken
 * here and not picked out of a camera roll. Null when the camera was closed
 * without one. Throws, in words for the technician, when the camera may not
 * be used.
 */
export async function takeVisitPhoto(): Promise<{ uri: string; mimeType: string } | null> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) throw new Error('Allow the camera for TexasRenters Inspect in the phone’s Settings, then take the photo.');
  const taken = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.82, exif: false });
  const asset = taken.canceled ? null : taken.assets[0];
  if (!asset) return null;
  const small = await downscaleForUpload({ uri: asset.uri, width: asset.width, height: asset.height });
  // Re-encoded as a JPEG when it was brought down in size; otherwise what the camera made.
  return { uri: small.uri, mimeType: small.uri === asset.uri ? (asset.mimeType ?? 'image/jpeg') : 'image/jpeg' };
}
