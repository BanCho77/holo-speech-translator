window.PopupShell = {
   setup() {
      document.querySelectorAll(".nav-btn").forEach((button) => {
         button.addEventListener("click", () => {
            document.querySelectorAll(".nav-btn").forEach((item) => {
               item.classList.toggle("active", item === button);
            });
            document.querySelectorAll(".page").forEach((page) => {
               page.classList.toggle("active", page.id === `page-${button.dataset.page}`);
            });
         });
      });

      const themeButton = document.getElementById("btnTheme");
      const languageSelect = document.getElementById("uiLanguage");

      if (themeButton) {
         themeButton.addEventListener("click", () => {
            const next =
               document.documentElement.dataset.theme === "light" ? "dark" : "light";
            document.documentElement.dataset.theme = next;
            chrome.storage.local.set({ popupTheme: next });
         });
      }

      if (languageSelect) {
         languageSelect.value = ExtensionI18n.lang;
         languageSelect.addEventListener("change", () => {
            const lang = ExtensionI18n.setLang(languageSelect.value);
            chrome.storage.local.set({ uiLanguage: lang });
            window.applyUiLanguage(lang);
         });
      }

      chrome.storage.local.get({ popupTheme: "dark" }, (stored) => {
         document.documentElement.dataset.theme =
            stored.popupTheme === "light" ? "light" : "dark";
      });
   },
};
