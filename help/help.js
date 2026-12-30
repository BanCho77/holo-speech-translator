const links = [...document.querySelectorAll(".sidebar nav a")];
const sections = links
  .map((link) => document.querySelector(link.getAttribute("href")))
  .filter(Boolean);

const observer = new IntersectionObserver((entries) => {
  const visible = entries
    .filter((entry) => entry.isIntersecting)
    .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];

  if (!visible) return;
  links.forEach((link) => {
    link.classList.toggle("active", link.getAttribute("href") === `#${visible.target.id}`);
  });
}, { rootMargin: "-10% 0px -65%", threshold: [0.05, 0.2, 0.5] });

sections.forEach((section) => observer.observe(section));

async function initHelpI18n() {
  await ExtensionI18n.load();
  ExtensionI18n.applyToElements();
}

initHelpI18n();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.uiLanguage) {
    ExtensionI18n.lang = changes.uiLanguage.newValue === "id" ? "id" : "en";
    ExtensionI18n.applyToElements();
  }
});
