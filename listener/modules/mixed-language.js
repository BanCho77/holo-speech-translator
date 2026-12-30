window.ListenerMixedLanguage = {
  detectScript(text) {
    const value = String(text || "");
    if (/\p{Script=Hiragana}|\p{Script=Katakana}/u.test(value)) return "ja";
    if (/\p{Script=Hangul}/u.test(value)) return "ko";
    if (/\p{Script=Han}/u.test(value)) return "zh";
    if (/\p{Script=Latin}/u.test(value)) return "latin";
    return "other";
  },

  split(text) {
    const value = String(text || "").replace(/\s+/g, " ").trim();
    if (!value) return [];

    const blocks = value
      .replace(/([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ0-9'’-]*(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ0-9'’-]*)*)/g,
        "\u0000latin:$1\u0000")
      .split("\u0000")
      .filter(Boolean);

    return blocks.map((block) => {
      if (block.startsWith("latin:")) return { text: block.slice(6).trim(), hint: "en" };
      const script = this.detectScript(block);
      return { text: block.trim(), hint: script === "latin" ? "en" : script };
    }).filter((block) => block.text);
  },

  sameTargetLanguage(hint, target) {
    if (hint === "en" || hint === "latin") return target === "en";
    if (hint === "ja") return target === "ja";
    if (hint === "ko") return target === "ko";
    if (hint === "zh") return target === "zh-CN" || target === "zh-TW";
    return false;
  },
};
