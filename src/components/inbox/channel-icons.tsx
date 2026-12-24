import type { SVGProps } from 'react';
import type { ChannelType } from '@/types';

/**
 * Single shared source for the per-channel badge, so the conversation
 * list, channel filter, message thread header, and per-message bubble
 * indicator can't drift — the same rationale already applied to
 * `CHAT_BG_CLASSES` in `message-thread.tsx`. Also used for the Settings
 * → Channels sub-nav (`channels-tab.tsx`).
 *
 * These are simplified, flat-color approximations of each platform's
 * mark (not the exact official logo asset) — legible down to the
 * ~10-14px sizes these render at across the inbox (h-2.5/h-3/h-3.5),
 * and colored rather than `currentColor`-based like the old Lucide
 * icons here, since a channel's identity IS its brand color at a
 * glance. Each accepts ordinary `<svg>` props (className, aria-label,
 * …) so every existing call site (`<ChannelIcon className="h-3 w-3" />`)
 * keeps working unchanged.
 */
type ChannelIconComponent = (props: SVGProps<SVGSVGElement>) => React.JSX.Element;

const WhatsAppIcon: ChannelIconComponent = (props) => (
  <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <circle cx="16" cy="16" r="16" fill="#25D366" />
    <path
      d="M16 7c-4.97 0-9 4.03-9 9 0 1.6.42 3.1 1.16 4.4L7 25l4.75-1.13A8.96 8.96 0 0 0 16 25c4.97 0 9-4.03 9-9s-4.03-9-9-9Z"
      fill="#fff"
    />
    <path
      d="M12.7 12.3c.2-.45.4-.46.6-.47h.5c.16 0 .38-.06.6.46l.75 1.8c.06.15.1.33 0 .53l-.3.5c-.1.2-.2.3-.1.5.4.7 1 1.3 1.7 1.7.2.1.3 0 .5-.1l.5-.3c.2-.1.38-.06.53 0l1.8.75c.52.22.46.44.46.6v.5c-.01.2-.02.4-.47.6-.9.4-1.9.4-2.8.05-1.9-.75-3.5-2.35-4.25-4.25-.35-.9-.35-1.9.05-2.8Z"
      fill="#25D366"
    />
  </svg>
);

const MessengerIcon: ChannelIconComponent = (props) => (
  <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <defs>
      <linearGradient id="channel-icon-messenger" x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
        <stop stopColor="#00B2FF" />
        <stop offset="0.5" stopColor="#2B7FFF" />
        <stop offset="1" stopColor="#B620E0" />
      </linearGradient>
    </defs>
    <path
      d="M16 3C8.6 3 3 8.3 3 15.2c0 3.7 1.9 7 5 9.2v4.1l4.6-2.5c1.1.3 2.3.5 3.4.5 7.4 0 13-5.3 13-12.1C29 8.3 23.4 3 16 3Z"
      fill="url(#channel-icon-messenger)"
    />
    <path d="M9 18.7l4.6-4.9 3.6 2.7 4.6-4.9-4.6 4.9-3.6-2.7-4.6 4.9Z" fill="#fff" />
  </svg>
);

const InstagramIcon: ChannelIconComponent = (props) => (
  <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <defs>
      <linearGradient id="channel-icon-instagram" x1="2" y1="30" x2="30" y2="2" gradientUnits="userSpaceOnUse">
        <stop stopColor="#FEDA75" />
        <stop offset="0.3" stopColor="#FA7E1E" />
        <stop offset="0.55" stopColor="#D62976" />
        <stop offset="0.78" stopColor="#962FBF" />
        <stop offset="1" stopColor="#4F5BD5" />
      </linearGradient>
    </defs>
    <rect width="32" height="32" rx="9" fill="url(#channel-icon-instagram)" />
    <rect x="8" y="8" width="16" height="16" rx="5" stroke="#fff" strokeWidth="2" />
    <circle cx="16" cy="16" r="4.2" stroke="#fff" strokeWidth="2" />
    <circle cx="21.5" cy="10.5" r="1.3" fill="#fff" />
  </svg>
);

const WebWidgetIcon: ChannelIconComponent = (props) => (
  <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <circle cx="16" cy="16" r="16" fill="#7C3AED" />
    <path
      d="M16 8c-4.97 0-9 3.58-9 8 0 2.13.94 4.06 2.48 5.5L8 26l4.9-1.9c.98.26 2.02.4 3.1.4 4.97 0 9-3.58 9-8s-4.03-8-9-8Z"
      fill="#fff"
    />
  </svg>
);

/** Vircle Chat (the Vircle mobile app's in-app chat): a white rounded
 *  speech bubble with three typing dots on a pink disc. */
const VircleChatIcon: ChannelIconComponent = (props) => (
  <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <circle cx="16" cy="16" r="16" fill="#EC4899" />
    <path
      d="M11 8h10a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4h-5.5L10 26v-4.1A4 4 0 0 1 7 18v-6a4 4 0 0 1 4-4Z"
      fill="#fff"
    />
    <circle cx="12" cy="15" r="1.4" fill="#EC4899" />
    <circle cx="16" cy="15" r="1.4" fill="#EC4899" />
    <circle cx="20" cy="15" r="1.4" fill="#EC4899" />
  </svg>
);

const EmailIcon: ChannelIconComponent = (props) => (
  <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <rect width="32" height="32" rx="8" fill="#0A66C2" />
    <rect x="6" y="9" width="20" height="14" rx="2" fill="#fff" />
    <path d="M7 10.5l9 6.5 9-6.5" stroke="#0A66C2" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** Gmail's envelope-with-a-red-M-fold silhouette, simplified — kept
 *  visually distinct from the blue Microsoft 365 envelope (EmailIcon
 *  above) since an account can connect both as separate channels. */
const GmailIcon: ChannelIconComponent = (props) => (
  <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <rect width="32" height="32" rx="8" fill="#fff" stroke="#E0E0E0" />
    <path d="M6 10.5v11a1.5 1.5 0 0 0 1.5 1.5h2V13.4L16 18l6.5-4.6V23h2A1.5 1.5 0 0 0 26 21.5v-11" fill="#EA4335" />
    <path d="M9.5 23V13.4L16 18l6.5-4.6V23h-13Z" fill="#fff" />
    <path d="M6 10.5 16 18l10-7.5" stroke="#EA4335" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    <path d="M7.5 10c-.83 0-1.5.67-1.5 1.5v-1A1.5 1.5 0 0 1 7.5 9h2v3.6l-2-1.5V10Z" fill="#FBBC05" />
    <path d="M24.5 10c.83 0 1.5.67 1.5 1.5v-1A1.5 1.5 0 0 0 24.5 9h-2v3.6l2-1.5V10Z" fill="#34A853" />
  </svg>
);

const TelegramIcon: ChannelIconComponent = (props) => (
  <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <circle cx="16" cy="16" r="16" fill="#2AABEE" />
    <path
      d="M7 15.5l3.8 1.4 1.5 4.8c.1.3.5.4.7.2l2.2-1.8 4 3c.3.2.7 0 .8-.3l3.5-13.3c.1-.4-.3-.8-.7-.6L7 14.6c-.4.1-.4.7 0 .9Z"
      fill="#fff"
    />
    <path d="M12.8 16.9l-.5 3.8 1.5-2.4-1-.4Z" fill="#C8DAEA" />
    <path d="M18.4 12.5l-6.1 3.9 1.5.6 7-4.4c.3-.2.1-.6-.3-.4l-2.1.3Z" fill="#C8DAEA" />
  </svg>
);

const LineIcon: ChannelIconComponent = (props) => (
  <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" {...props}>
    <rect width="32" height="32" rx="8" fill="#06C755" />
    <path
      d="M26 15.1C26 10.6 21.5 7 16 7S6 10.6 6 15.1c0 4 3.6 7.4 8.4 8.1.3.1.8.3.9.6.1.3.1.7 0 1l-.1.7c0 .3-.2 1.3 1.1.7s7.2-4.3 9.8-7.3c1.2-1.4 1.9-2.9 1.9-4.8Z"
      fill="#fff"
    />
    <path
      d="M13.8 17.6h-2.3V13c0-.3-.2-.5-.5-.5s-.5.2-.5.5v5.1c0 .3.2.5.5.5h2.8c.3 0 .5-.2.5-.5s-.2-.5-.5-.5ZM15.3 12.5c-.3 0-.5.2-.5.5v5.1c0 .3.2.5.5.5s.5-.2.5-.5V13c0-.3-.2-.5-.5-.5ZM21.2 12.5c-.3 0-.5.2-.5.5v3l-2.3-3.3c-.1-.1-.3-.2-.4-.2h-.1c-.3 0-.5.2-.5.5v5.1c0 .3.2.5.5.5s.5-.2.5-.5v-3l2.3 3.3c.1.1.3.2.4.2h.1c.3 0 .5-.2.5-.5V13c0-.3-.2-.5-.5-.5Z"
      fill="#06C755"
    />
  </svg>
);

export const CHANNEL_ICONS: Record<ChannelType, ChannelIconComponent> = {
  whatsapp: WhatsAppIcon,
  web_widget: WebWidgetIcon,
  messenger: MessengerIcon,
  instagram: InstagramIcon,
  email: EmailIcon,
  gmail: GmailIcon,
  vircle_chat: VircleChatIcon,
  telegram: TelegramIcon,
  line: LineIcon,
};
