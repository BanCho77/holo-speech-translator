window.ListenerSentenceSegmenter = {
  clean(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  },

  split(text, language) {
    const value = this.clean(text);
    if (!value) return [];
    const lang = String(language || "").toLowerCase();

    if (lang.startsWith("ja")) {
      return value.split(/(?<=[。！？.!?\n])/u).map((part) => this.clean(part)).filter(Boolean);
    }
    if (lang.startsWith("zh")) {
      return value.split(/(?<=[。！？.!?；，、])/u).map((part) => this.clean(part)).filter(Boolean);
    }
    if (lang.startsWith("ko")) {
      return value.split(/(?<=[.!?。！？])/u).map((part) => this.clean(part)).filter(Boolean);
    }
    return value.split(/(?<=[,.!?;:\n])/u).map((part) => this.clean(part)).filter(Boolean);
  },

  effectivePause(preset, language, configured) {
    const lang = String(language || "").toLowerCase();
    const isCjk = lang.startsWith("ja") || lang.startsWith("ko") || lang.startsWith("zh");
    if (preset === "fast") return 300;
    if (preset === "normal") return isCjk ? 650 : 500;
    if (preset === "cjk") return isCjk ? 1050 : 700;
    if (lang.startsWith("ja")) return 700;
    if (lang.startsWith("ko")) return 800;
    if (lang.startsWith("zh")) return 900;
    const userValue = Number(configured);
    return Number.isFinite(userValue) ? Math.min(1800, Math.max(300, userValue)) : 600;
  },
};
