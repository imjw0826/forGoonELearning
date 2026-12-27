"use client";

import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { redactTrackedUrl } from "@/lib/analytics-url";

// beforeSend is a function, so it has to be passed from a client component.
function redact<T extends { url: string }>(event: T): T {
  return { ...event, url: redactTrackedUrl(event.url) };
}

export function VercelInsights() {
  return (
    <>
      <Analytics beforeSend={redact} />
      <SpeedInsights beforeSend={redact} />
    </>
  );
}
