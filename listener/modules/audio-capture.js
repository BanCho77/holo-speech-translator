window.ListenerAudioCapture = {
  async getStreamId(tabId) {
    return new Promise((resolve, reject) => {
      chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
        const err = chrome.runtime.lastError;
        if (err || !streamId) reject(new Error(err?.message || "Tab audio capture failed."));
        else resolve(streamId);
      });
    });
  },

  async getMediaStream(tabId) {
    const streamId = await this.getStreamId(tabId);
    return navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: "tab",
          chromeMediaSourceId: streamId,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      },
      video: false,
    });
  },
};
