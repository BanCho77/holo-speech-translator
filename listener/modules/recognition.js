window.ListenerRecognition = {
  create(language, track, handlers) {
    const Constructor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Constructor) throw new Error(ET("recognitionUnavailableTitle"));

    const recognition = new Constructor();
    recognition.lang = language || "ja-JP";
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onstart = handlers.onstart;
    recognition.onresult = handlers.onresult;
    recognition.onerror = handlers.onerror;
    recognition.onend = handlers.onend;
    recognition.start(track);
    return recognition;
  },
};