import React from "react";

// The apex and crossbar stay recognizable at sidebar scale.
export default function AtlasMark({ theme = "observatory", size = 32 }) {
  const id = React.useId().replace(/:/g, "");
  const metal = "url(#" + id + ")";
  const detailed = size >= 38;
  return (
    <svg
      data-mark={theme}
      className="atlas-emblem"
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id} x1="0%" y1="0%" x2="95%" y2="85%">
          <stop stopColor="currentColor" />
          <stop offset=".32" stopColor="var(--mark-shine,currentColor)" />
          <stop offset=".6" stopColor="currentColor" />
          <stop offset=".82" stopColor="var(--mark-ink)" />
          <stop offset="1" stopColor="currentColor" />
        </linearGradient>
      </defs>
      {theme === "drafting" ? (
        <>
          <path d="M3 38h42M24 2v10M6 34v9m36-9v9" strokeWidth="1.2" />
          <path
            d="M8 37 24 7l16 30M16 27h16"
            stroke="var(--mark-ink)"
            strokeWidth="4"
          />
          <path
            d="M5 42 13 32 9 30Z M43 42 35 32 39 30Z"
            fill="var(--mark-ink)"
            stroke="none"
          />
          <circle
            cx="24"
            cy="10"
            r="4.3"
            fill="var(--mark-ink)"
            strokeWidth="1.5"
          />
          <circle cx="24" cy="10" r="1.25" fill="currentColor" />
          <path d="M13 25h22M19 23v4m10-4v4" strokeWidth="1.6" />
          {detailed && (
            <path
              d="M3 30A22 22 0 0 0 45 30M5 18h10M33 18h10M24 33v10"
              strokeWidth=".8"
              strokeDasharray="2 2"
            />
          )}
        </>
      ) : theme === "deep" ? (
        <>
          {detailed && (
            <>
              <path
                d="M5 38 24 6l17 32-19-9Z"
                fill={metal}
                opacity=".16"
                stroke="none"
              />
              <ellipse
                cx="23"
                cy="25"
                rx="24"
                ry="10"
                transform="rotate(-32 23 25)"
                stroke={metal}
                strokeWidth=".75"
                strokeDasharray="1 2"
              />
              <path d="M7 11v8m-4-4h8m19 21v7m-3.5-3.5h7" strokeWidth="1" />
            </>
          )}
          <path
            stroke={metal}
            d="M5 38 24 6l17 32-19-9L5 38Z"
            strokeLinejoin="round"
            strokeWidth="2.4"
          />
          <path d="m24 6-2 23m-10-3 24-6" strokeWidth="1.2" />
          {[
            [5, 38],
            [24, 6],
            [41, 38],
            [22, 29],
            [12, 26],
          ].map(([x, y]) => (
            <circle key={x} cx={x} cy={y} r="2.35" fill="currentColor" />
          ))}
          <path
            d="m36 11 1.8 7.2L45 20l-7.2 1.8L36 29l-1.8-7.2L27 20l7.2-1.8Z"
            fill="var(--mark-ink)"
            stroke="none"
          />
        </>
      ) : (
        <>
          <circle cx="24" cy="25" r="19.5" stroke={metal} strokeWidth="1.2" />
          {detailed && (
            <g stroke={metal}>
              <circle cx="24" cy="25" r="17.5" strokeWidth=".6" />
              {Array.from({ length: 48 }, (_, i) => (
                <path
                  key={i}
                  transform={"rotate(" + i * 7.5 + " 24 25)"}
                  d={i % 6 ? "M24 4v1.5" : "M24 2v5"}
                  strokeWidth={i % 6 ? 0.6 : 1.2}
                />
              ))}
              <path
                d="M24 27 25.5 31 29 32 25.5 33 24 37 22.5 33 19 32 22.5 31Z"
                fill="currentColor"
                stroke="none"
              />
            </g>
          )}
          <path
            d="M11 38 24 9l13 29M8 38h9m14 0h9"
            stroke={metal}
            strokeWidth="2.9"
          />
          <ellipse
            cx="24"
            cy="26"
            rx="23"
            ry="6.8"
            transform="rotate(-19 24 26)"
            stroke="var(--mark-ink)"
            strokeWidth="1.7"
          />
          <path d="M24 0q1 7 8 8-7 1-8 8-1-7-8-8 7-1 8-8" fill="currentColor" />
          <circle
            cx="41"
            cy="17"
            r="2.2"
            fill="var(--mark-ink)"
            stroke="none"
          />
        </>
      )}
    </svg>
  );
}
