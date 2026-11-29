// The workspace's Collab card: whether Collab is on, the mail accounts its members
// connected and the mail they store (contracts/collab.md "Storage"). It is on Pro and
// Premium, paid or complimentary; the complimentary plan card changes it.

import { useTranslation } from "react-i18next";
import { FlagPill } from "@/components/pills";
import { KV, Section } from "@/components/layout";
import type { AdminWorkspace } from "@/lib/api/types";
import { bytes, number } from "@/lib/format";

export function CollabSection({ w, billing }: { w: AdminWorkspace; billing: boolean }) {
  const { t } = useTranslation(["workspaces", "health"]);
  const c = w.collab;
  return (
    <Section title={t("collab.title")}>
      <KV
        items={[
          [t("collab.title"), <FlagPill on={c.enabled} yes={t("health:on")} no={t("health:off")} />],
          [t("collab.accounts"), <span className="mono tabular-nums">{number(c.accounts)}</span>],
          [
            t("collab.stored"),
            <span className="mono tabular-nums">
              {bytes(c.storage_used_bytes)}
              <span className="text-fg-3"> {w.entitlements.collab_storage_gb === 0 ? t("collab.ofUnlimited") : t("collab.ofGb", { gb: number(w.entitlements.collab_storage_gb) })}</span>
            </span>,
          ],
        ]}
      />
      <p className="mt-3 text-[11.5px] leading-4 text-fg-3">{billing ? t("collab.hintBilling") : t("collab.hintNoBilling")}</p>
    </Section>
  );
}
