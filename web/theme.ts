// Studio's dark theme is the `dark` class on <html> (web/ui/styles/global.css). Follow the system setting.
const media = matchMedia("(prefers-color-scheme: dark)");
const apply = () => document.documentElement.classList.toggle("dark", media.matches);
apply();
media.addEventListener("change", apply);
