// Storage selection from the configuration (B2). Production must use the private bucket.
import type { Config } from '../config.js';
import { createFilesystemStorage, createS3Storage, type ObjectStorage } from './storage.js';

export type StorageConfig = Pick<
  Config,
  | 'NODE_ENV'
  | 'STORAGE_DRIVER'
  | 'STORAGE_DIR'
  | 'STORAGE_ENDPOINT'
  | 'STORAGE_REGION'
  | 'STORAGE_BUCKET'
  | 'STORAGE_ACCESS_KEY_ID'
  | 'STORAGE_SECRET_ACCESS_KEY'
  | 'STORAGE_FORCE_PATH_STYLE'
>;

/** Throws (naming missing keys, never values) when the configuration can't serve files. */
export const createStorage = (config: StorageConfig): ObjectStorage => {
  if (config.STORAGE_DRIVER === 'filesystem') {
    if (config.NODE_ENV === 'production') {
      throw new Error('STORAGE_DRIVER=filesystem is not allowed in production (§10.2)');
    }
    return createFilesystemStorage(config.STORAGE_DIR);
  }
  const missing = (
    [
      'STORAGE_ENDPOINT',
      'STORAGE_BUCKET',
      'STORAGE_ACCESS_KEY_ID',
      'STORAGE_SECRET_ACCESS_KEY',
    ] as const
  ).filter((key) => config[key] === undefined);
  if (missing.length > 0) throw new Error(`Storage configuration missing: ${missing.join(', ')}`);
  return createS3Storage({
    endpoint: config.STORAGE_ENDPOINT ?? '',
    region: config.STORAGE_REGION,
    bucket: config.STORAGE_BUCKET ?? '',
    accessKeyId: config.STORAGE_ACCESS_KEY_ID ?? '',
    secretAccessKey: config.STORAGE_SECRET_ACCESS_KEY ?? '',
    forcePathStyle: config.STORAGE_FORCE_PATH_STYLE,
  });
};

export { createFilesystemStorage, createS3Storage, signV4, type ObjectStorage } from './storage.js';
