import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

import { CAMERA_PERMISSION_DENIED, isCameraPermissionDeniedError, isPickerCacheUri, pickCamera, pickImage } from '../src/platform/file-picker';

jest.mock('expo-image-picker', () => ({
  PermissionStatus: {
    DENIED: 'denied',
    GRANTED: 'granted',
    UNDETERMINED: 'undetermined',
  },
  UIImagePickerPreferredAssetRepresentationMode: {
    Automatic: 'automatic',
    Compatible: 'compatible',
    Current: 'current',
  },
  getPendingResultAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
}));

const originalPlatform = Platform.OS;

function setPlatform(os: 'android' | 'ios') {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: os, writable: true });
}

afterEach(() => {
  setPlatform(originalPlatform as 'android' | 'ios');
  jest.resetAllMocks();
});

test('only treats picker-owned cache file URIs as temporary', () => {
  expect(isPickerCacheUri('file:///data/user/0/com.taskhandoff.mobile/cache/photo.jpg')).toBe(true);
  expect(isPickerCacheUri('file:///var/mobile/Containers/Data/Application/id/Library/Caches/photo.jpg')).toBe(true);
  expect(isPickerCacheUri('file:///var/mobile/Media/DCIM/photo.jpg')).toBe(false);
  expect(isPickerCacheUri('content://media/external/images/1')).toBe(false);
});

test('requests compatible iOS representations so camera HEIC photos are delivered as JPEG', async () => {
  setPlatform('ios');
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({
    canceled: false,
    assets: [{
      uri: 'file:///var/mobile/Containers/Data/Application/id/Library/Caches/photo.jpg',
      width: 3024,
      height: 4032,
      fileName: 'photo.jpg',
      fileSize: 1024,
      mimeType: 'image/jpeg',
    }],
  });

  const picked = await pickImage();

  expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith({
    mediaTypes: ['images'],
    allowsEditing: false,
    quality: 1,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  });
  expect(picked).toMatchObject({ name: 'photo.jpg', mime: 'image/jpeg', kind: 'image' });
});

test('does not pass the iOS-only representation option on Android', async () => {
  setPlatform('android');
  jest.mocked(ImagePicker.getPendingResultAsync).mockResolvedValue(null);
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: true, assets: null });

  await pickImage();

  expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith({
    mediaTypes: ['images'],
    allowsEditing: false,
    quality: 1,
  });
});

test('requests camera permission and returns JPEG camera captures as image attachments', async () => {
  setPlatform('ios');
  jest.mocked(ImagePicker.requestCameraPermissionsAsync).mockResolvedValue({
    canAskAgain: true,
    expires: 'never',
    granted: true,
    status: ImagePicker.PermissionStatus.GRANTED,
  });
  jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValue({
    canceled: false,
    assets: [{
      uri: 'file:///var/mobile/Containers/Data/Application/id/Library/Caches/photo.jpg',
      width: 3024,
      height: 4032,
      fileName: 'photo.jpg',
      fileSize: 2048,
      mimeType: 'image/jpeg',
    }],
  });

  const captured = await pickCamera();

  expect(ImagePicker.requestCameraPermissionsAsync).toHaveBeenCalledTimes(1);
  expect(ImagePicker.launchCameraAsync).toHaveBeenCalledWith({
    mediaTypes: ['images'],
    allowsEditing: false,
    quality: 1,
  });
  expect(captured).toMatchObject({ kind: 'image', mime: 'image/jpeg', name: 'photo.jpg', temporary: true });
});

test('reports denied camera permission without opening the camera', async () => {
  setPlatform('ios');
  jest.mocked(ImagePicker.requestCameraPermissionsAsync).mockResolvedValue({
    canAskAgain: false,
    expires: 'never',
    granted: false,
    status: ImagePicker.PermissionStatus.DENIED,
  });

  let failure: unknown;
  try {
    await pickCamera();
  } catch (cause) {
    failure = cause;
  }

  expect(failure).toMatchObject({ code: CAMERA_PERMISSION_DENIED });
  expect(isCameraPermissionDeniedError(failure)).toBe(true);
  expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
});

test('returns undefined when the camera is cancelled', async () => {
  setPlatform('ios');
  jest.mocked(ImagePicker.requestCameraPermissionsAsync).mockResolvedValue({
    canAskAgain: true,
    expires: 'never',
    granted: true,
    status: ImagePicker.PermissionStatus.GRANTED,
  });
  jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValue({ canceled: true, assets: null });

  await expect(pickCamera()).resolves.toBeUndefined();
});

test('recovers an Android camera result left pending after activity destruction', async () => {
  setPlatform('android');
  jest.mocked(ImagePicker.getPendingResultAsync).mockResolvedValue({
    canceled: false,
    assets: [{
      uri: 'file:///data/user/0/com.taskhandoff.mobile/cache/photo.jpg',
      width: 1080,
      height: 1440,
      fileName: 'photo.jpg',
      fileSize: 512,
      mimeType: 'image/jpeg',
    }],
  });

  const captured = await pickCamera();

  expect(ImagePicker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
  expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
  expect(captured).toMatchObject({ kind: 'image', mime: 'image/jpeg', name: 'photo.jpg', temporary: true });
});
