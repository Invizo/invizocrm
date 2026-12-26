const line = {
  viewBox: "0 0 24 24",
  width: 22,
  height: 22,
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.9,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

export const Icon = {
  search: (
    <svg {...line}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4 4" />
    </svg>
  ),
  person: (
    <svg {...line}>
      <circle cx="12" cy="8.5" r="3.8" />
      <path d="M5 20c.8-3.8 3.6-5.6 7-5.6s6.2 1.8 7 5.6" />
    </svg>
  ),
  chat: (
    <svg {...line}>
      <path d="M4 5h16v11H11l-5 4v-4H4z" />
    </svg>
  ),
  dots: (
    <svg {...line} strokeWidth={3}>
      <path d="M12 5h.01M12 12h.01M12 19h.01" />
    </svg>
  ),
  close: (
    <svg {...line}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  ),
  smile: (
    <svg {...line}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.5 14c2 2.2 5 2.2 7 0M9 9.8h.01M15 9.8h.01" />
    </svg>
  ),
  meh: (
    <svg {...line}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.8 14.8h6.4M9 9.8h.01M15 9.8h.01" />
    </svg>
  ),
  frown: (
    <svg {...line}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.5 15.6c2-2.2 5-2.2 7 0M9 9.8h.01M15 9.8h.01" />
    </svg>
  ),
  clip: (
    <svg {...line}>
      <path d="M19 11l-7.5 7.5a4.5 4.5 0 01-6.4-6.4L13 4.2a3 3 0 014.3 4.3l-7.8 7.8a1.5 1.5 0 01-2.1-2.1L14 7.6" />
    </svg>
  ),
  send: (
    <svg {...line}>
      <path d="M4 12l16-7-5 15-3-6z" />
    </svg>
  ),
};
