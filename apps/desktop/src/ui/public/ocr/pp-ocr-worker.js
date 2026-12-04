/* Local bridge for pinned Tesseract.js 7.0.0. All imports are bundled siblings.
 * Its language loader normally fetches a CDN. Supply the bundled byte array
 * before dispatch instead, so file:// and HTTP run the identical offline path.
 * This wrapper also lets the app own/terminate the Worker during initialization.
 */
'use strict';
importScripts('./english-lstm.js');
const englishData = Uint8Array.from(atob(self.__ppEnglishGzip), character => character.charCodeAt(0));
delete self.__ppEnglishGzip;
let currentJob = null;
self.addEventListener('message', event => {
  const packet = event.data;
  currentJob = packet;
  if (packet?.action === 'loadLanguage') {
    packet.payload.langs = [{ code:'eng', data:englishData }];
    packet.payload.options = { cacheMethod:'none', gzip:true, lstmOnly:true };
  }
});
self.addEventListener('unhandledrejection', event => {
  event.preventDefault();
  if (currentJob) self.postMessage({ jobId:currentJob.jobId, workerId:currentJob.workerId, action:currentJob.action, status:'reject', data:'Local OCR worker initialization failed.' });
});
importScripts('./tesseract-worker-7.0.0.min.js');
