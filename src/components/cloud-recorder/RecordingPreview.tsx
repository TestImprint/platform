/** A schematic preview of turning a browser interaction into a sequence of steps. */
export function RecordingPreview() {
  return (
    <div className="cr-preview" aria-hidden="true">
      <svg viewBox="0 0 394 236" fill="none" strokeLinecap="round" strokeLinejoin="round">
        <defs>
          <linearGradient id="cr-glass" x1="0" x2="1" y1="1" y2="0">
            <stop stopColor="var(--workspace-panel)" />
            <stop offset="1" stopColor="var(--cr-glass)" />
          </linearGradient>
          <linearGradient id="cr-edge">
            <stop stopColor="currentColor" stopOpacity=".36" />
            <stop offset=".55" stopColor="currentColor" />
            <stop offset="1" stopColor="var(--workspace-accent)" />
          </linearGradient>
        </defs>
        <g stroke="currentColor" strokeOpacity=".42">
          <rect x="47" y="46" width="235" height="146" rx="10" fill="var(--workspace-panel)" />
          <rect x="37" y="36" width="235" height="146" rx="10" fill="var(--workspace-panel)" />
        </g>
        <rect
          x="27"
          y="26"
          width="235"
          height="146"
          rx="10"
          fill="url(#cr-glass)"
          stroke="url(#cr-edge)"
          strokeWidth="1.5"
        />
        <path stroke="currentColor" strokeOpacity=".55" d="M27 51h235" />
        <g fill="currentColor">
          <circle cx="42" cy="39" r="2.6" />
          <circle cx="52" cy="39" r="2.6" />
          <circle cx="62" cy="39" r="2.6" />
          <rect x="45" y="69" width="66" height="6" rx="3" opacity=".85" />
          <rect x="45" y="85" width="128" height="4" rx="2" opacity=".48" />
          <rect x="45" y="96" width="102" height="4" rx="2" opacity=".48" />
        </g>
        <circle cx="225" cy="39" r="3" fill="var(--color-rose-400)" />
        <path stroke="currentColor" strokeWidth="3" d="M234 39h12" />
        <g stroke="var(--workspace-accent)">
          <rect x="45" y="116" width="84" height="31" rx="5" fill="var(--workspace-accent)" fillOpacity=".17" />
          <path d="M61 132h31m14-4 4 4-4 4" strokeWidth="3" />
          <path d="M39 120v-10h10m76 0h10v10m0 23v10h-10m-76 0H39v-10" opacity=".8" />
          <path d="M148 132h41q16 0 16-16V99q0-16 16-16h91" strokeWidth="1.5" strokeDasharray="3 6" />
          <circle cx="205" cy="109" r="4" fill="var(--workspace-panel)" />
        </g>
        <path d="M330 83v103" stroke="currentColor" strokeDasharray="3 4" strokeWidth="1.5" />
        <g strokeWidth="1.6" stroke="var(--workspace-accent)">
          <rect x="312" y="65" width="36" height="36" rx="9" fill="var(--cr-glass)" />
          <path d="m323 75 15 7-6 2-2 6zM332 84l5 6" />
          <rect
            x="312"
            y="117"
            width="36"
            height="36"
            rx="9"
            stroke="currentColor"
            fill="var(--workspace-panel)"
          />
          <path d="M323 132v-4h14v4m-7-4v14m-3 0h6" stroke="var(--color-violet-300)" />
          <rect
            x="312"
            y="169"
            width="36"
            height="36"
            rx="9"
            stroke="currentColor"
            fill="var(--workspace-panel)"
          />
          <path d="m323 187 5 5 9-10" strokeWidth="2.3" stroke="var(--color-emerald-400)" />
        </g>
        <g className="cr-cursor">
          <circle cx="118" cy="141" r="18" stroke="var(--workspace-accent)" opacity=".7" />
          <circle cx="118" cy="141" r="25" stroke="var(--workspace-accent)" opacity=".26" />
          <path
            d="m117 139 14 46 7-16 18 20 9-9-19-18 17-6Z"
            fill="var(--workspace-accent)"
            stroke="var(--workspace-canvas)"
            strokeWidth="3"
          />
        </g>
      </svg>
    </div>
  );
}
