export function uploadAttachment(id: string, file: Blob, over: AbortSignal, progress: (bytes: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", `/api/attachments/${id}`);
    request.upload.onprogress = (event) => { progress(event.loaded); };
    request.onloadend = () => { if (request.status === 204) resolve(); else reject(new Error("Upload failed")); };
    over.addEventListener("abort", () => { request.abort(); });
    request.send(file);
  });
}
