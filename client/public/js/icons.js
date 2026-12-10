export function icon(name, cls = '') {
  return `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

export const brandMark = `<svg class="brand-mark" viewBox="0 0 64 64" aria-hidden="true">
  <defs>
    <linearGradient id="bm-grad" x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
      <stop stop-color="#e2ff00"/><stop offset="1" stop-color="#a8cc00"/>
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="0" fill="#141410"/>
  <path d="M32 8 52.8 20v24L32 56 11.2 44V20L32 8Z" fill="none" stroke="url(#bm-grad)" stroke-width="2.4"/>
  <circle cx="32" cy="32" r="11" fill="none" stroke="url(#bm-grad)" stroke-width="2.4"/>
  <path d="M32 24.5v15M24.5 32h15" stroke="#141410" stroke-width="5.4" stroke-linecap="round"/>
  <path d="M32 24.5v15M24.5 32h15" stroke="url(#bm-grad)" stroke-width="2.4" stroke-linecap="round"/>
  <circle cx="32" cy="20.5" r="2.2" fill="#f2f2e9"/>
  <circle cx="43.5" cy="32" r="2.2" fill="#f2f2e9"/>
  <circle cx="32" cy="43.5" r="2.2" fill="#f2f2e9"/>
  <circle cx="20.5" cy="32" r="2.2" fill="#f2f2e9"/>
</svg>`;
