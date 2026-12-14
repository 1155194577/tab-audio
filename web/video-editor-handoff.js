export function isVideoEditorMobile(device) {
  return device.userAgentData?.mobile === true ||
    /Android|iPhone|iPad|iPod|Mobile|IEMobile|Opera Mini|Silk\//i.test(device.userAgent) ||
    (/Macintosh/i.test(device.userAgent) && device.maxTouchPoints > 1);
}

function withHandoff(mode, operation) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("tab-audio-video-editor", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("projects");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("projects", mode);
      const result = operation(tx.objectStore("projects"));
      tx.oncomplete = () => { db.close(); resolve(result.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

export async function stageVideoEditorProject(project) {
  const id = crypto.randomUUID();
  await withHandoff("readwrite", store => store.put(project, id));
  return `/video/editor/#/editor?tab-audio=${id}`;
}

export function pendingVideoEditorProject(id) {
  return withHandoff("readonly", store => store.get(id));
}

export function clearVideoEditorProject(id) {
  return withHandoff("readwrite", store => store.delete(id));
}
