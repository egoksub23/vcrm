import type { ReactNode } from "react";

import { IncidentsNav } from "@/components/incidents/incidents-nav";

/**
 * Every Incidents page sits beside the section's own column. Like Sembang, it fills the whole area under the header (it cancels the shell's padding) and
 * the column and the page scroll on their own. Printing (an incident record) drops the column and lets the page flow.
 */
export default function IncidentsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="-m-4 flex flex-col sm:-m-6 lg:h-[calc(100dvh-3.5rem)] lg:flex-row lg:overflow-hidden print:m-0 print:block print:h-auto print:overflow-visible">
      <IncidentsNav />
      <div className="min-w-0 flex-1 p-4 sm:p-6 lg:overflow-y-auto print:overflow-visible print:p-0">{children}</div>
    </div>
  );
}
