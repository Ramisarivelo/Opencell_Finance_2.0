import { z } from "zod";
export const UPLOAD_CHUNK_BYTES = 1024 * 1024;
export const MAX_UPLOAD_BYTES = 100 * UPLOAD_CHUNK_BYTES;
export const UploadStartSchema = z.strictObject({
  filename: z
    .string()
    .min(1)
    .max(200)
    .regex(/\.(xlsx|csv)$/i),
  size: z.number().int().positive().max(MAX_UPLOAD_BYTES),
  closingDate: z.string(),
});
export const UploadChunkSchema = z.strictObject({
  seq: z.number().int().min(0).max(99),
  base64: z
    .string()
    .min(4)
    .max(Math.ceil(UPLOAD_CHUNK_BYTES / 3) * 4),
});
