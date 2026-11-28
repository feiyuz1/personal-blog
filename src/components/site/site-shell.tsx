import type { ReactNode } from "react";

import { Live2DPet } from "@/components/site/live2d-pet";
import { MascotMount } from "@/features/mascot";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";
import { SiteVisit } from "@/components/site/site-visit";
import type { SiteConfig } from "@/types/content";

export function SiteShell({
  children,
  config,
  showSearchLink = true,
  trackVisit = true,
}: {
  children: ReactNode;
  config: SiteConfig;
  showSearchLink?: boolean;
  trackVisit?: boolean;
}) {
  return (
    <div className="min-h-screen">
      <SiteHeader config={config} showSearchLink={showSearchLink} />
      <main>{children}</main>
      <SiteFooter config={config} />
      {trackVisit ? <SiteVisit /> : null}
      <MascotMount
        hostContext={{
          site: {
            name: config.title,
            description: config.description,
          },
        }}
        renderer={<Live2DPet />}
      />
    </div>
  );
}
