// Makes a .notch element smoothly resize to fit its .notch-inner content.
export function morphing(notch: HTMLElement, inner: HTMLElement) {
  const fit = () => {
    notch.style.width = `${Math.ceil(inner.scrollWidth)}px`;
    notch.style.height = `${Math.ceil(inner.scrollHeight)}px`;
  };
  new ResizeObserver(fit).observe(inner);
  fit();
  return {
    show() { notch.classList.remove("out"); notch.style.animation = "none"; void notch.offsetWidth; notch.style.animation = ""; fit(); },
    hide() { notch.classList.add("out"); },
  };
}

/** The notch's glow colour for each app theme, as "r,g,b". */
export function notchAccent(theme: string | undefined): string {
  switch (theme) {
    case "midnight": return "164,174,255";
    case "forest": return "79,224,166";
    case "sunset": return "255,150,100";
    case "mono": return "236,236,240";
    default: return "90,216,255";
  }
}
