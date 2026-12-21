import { AttachmentUploads } from "../../src/handler/attachment_uploads.ts";
import { testTmp } from "./tmp.ts";

export function testUploads(): AttachmentUploads {
  return new AttachmentUploads(testTmp(`uploads-${crypto.randomUUID()}`));
}
