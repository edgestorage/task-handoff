import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';
import type { AiSessionPastedTextPresentation } from '@task-handoff/control-plane-client';

export const CAMERA_PERMISSION_DENIED = 'CAMERA_PERMISSION_DENIED';

export type MobileLocalFile = {
  uri: string;
  name: string;
  mime: string | undefined;
  size: number | undefined;
  kind: 'image' | 'file';
  temporary?: boolean;
  textPresentation?: AiSessionPastedTextPresentation;
};

export async function pickDocument(): Promise<MobileLocalFile | undefined> {
  const result = await DocumentPicker.getDocumentAsync({
    copyToCacheDirectory: true,
    multiple: false,
    type: '*/*',
  });
  if (result.canceled) return undefined;
  const asset = result.assets[0];
  return {
    uri: asset.uri,
    name: asset.name,
    mime: asset.mimeType,
    size: asset.size,
    kind: 'file',
    temporary: true,
  };
}

export function isCameraPermissionDeniedError(cause: unknown) {
  return Boolean(cause && typeof cause === 'object' && 'code' in cause && (cause as { code?: unknown }).code === CAMERA_PERMISSION_DENIED);
}

async function pendingImagePickerResult(): Promise<ImagePicker.ImagePickerResult | null> {
  if (Platform.OS !== 'android') return null;
  const result = await ImagePicker.getPendingResultAsync();
  if (!result) return null;
  if ('code' in result) throw Object.assign(new Error(result.message), { code: result.code });
  return result;
}

function localImageFile(asset: ImagePicker.ImagePickerAsset): MobileLocalFile {
  return {
    uri: asset.uri,
    name: asset.fileName || 'image',
    mime: asset.mimeType ?? undefined,
    size: asset.fileSize ?? undefined,
    kind: 'image',
    temporary: isPickerCacheUri(asset.uri),
  };
}

async function pickImageWith(launch: () => Promise<ImagePicker.ImagePickerResult>): Promise<MobileLocalFile | undefined> {
  const result = await pendingImagePickerResult() ?? await launch();
  if (result.canceled) return undefined;
  const asset = result.assets?.[0];
  return asset ? localImageFile(asset) : undefined;
}

export async function pickImage(): Promise<MobileLocalFile | undefined> {
  return pickImageWith(() => ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: false,
    quality: 1,
    ...(Platform.OS === 'ios'
      ? { preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible }
      : {}),
  }));
}

export async function pickCamera(): Promise<MobileLocalFile | undefined> {
  return pickImageWith(async () => {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      throw Object.assign(new Error('Camera permission is required to take a photo.'), { code: CAMERA_PERMISSION_DENIED });
    }
    return ImagePicker.launchCameraAsync({ mediaTypes: ['images'], allowsEditing: false, quality: 1 });
  });
}

export function isPickerCacheUri(uri: string) {
  if (!uri.startsWith('file:')) return false;
  try {
    return new URL(uri).pathname.split('/').some((part) => part.toLowerCase() === 'cache' || part.toLowerCase() === 'caches');
  } catch {
    return false;
  }
}
