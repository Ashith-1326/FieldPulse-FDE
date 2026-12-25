"use client";
import { useEffect } from "react";
import { Btn, Card } from "@/components/ui";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <Card className="p-6">
      <div role="alert">
        <h2 className="text-base font-semibold text-ink">This section failed to render</h2>
        <p className="mt-1 text-sm text-muted">The rest of the console is unaffected. Retry this section, or pick another page from the navigation.</p>
        {error.digest && <p className="mono mt-2 text-[11px] text-muted">Reference {error.digest}</p>}
        <Btn className="mt-4" onClick={reset}>Retry</Btn>
      </div>
    </Card>
  );
}
