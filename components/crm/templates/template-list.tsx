"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { TableBox } from "@/components/invizo/ui/table-box";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";
import { textsOf } from "@/lib/templates/blocks";
import type { TemplateView } from "@/lib/templates/store";

const shortened = (text: string) => (text.length > 80 ? `${text.slice(0, 80).trimEnd()}…` : text);

export const TEMPLATES = ["templates"];
export const useTemplates = () =>
  useQuery({
    queryKey: TEMPLATES,
    queryFn: () => request<{ templates: TemplateView[]; mayShare: boolean }>("/api/templates"),
  });

export function TemplateList() {
  const t = useT("templates");
  const format = useFormat();
  const query = useTemplates();
  const create = (
    <Link className="shell-btn" data-variant="primary" href="/settings/templates/new">
      {t("create")}
    </Link>
  );
  return (
    <>
      <PageHeader title={t("title")} subtitle={t("body")} actions={query.data?.templates.length ? create : undefined} />
      <QueryState query={query} what={t("title")}>
        {({ templates }) =>
          templates.length ? (
            <TableBox>
              <table className="shell-table crm-table">
                <thead>
                  <tr>
                    <th scope="col">{t("name")}</th>
                    <th scope="col">{t("channel")}</th>
                    <th scope="col">{t("content")}</th>
                    <th scope="col">{t("whoUses")}</th>
                    <th scope="col">{t("changed")}</th>
                  </tr>
                </thead>
                <tbody>
                  {templates.map((entry) => (
                    <tr key={entry.id}>
                      <td data-main>
                        <Link className="link" href={`/settings/templates/${entry.id}`}>
                          {entry.name}
                        </Link>
                      </td>
                      <td data-label={t("channel")}>{t(`channel_${entry.channel}`)}</td>
                      <td data-label={t("content")} style={{ overflowWrap: "anywhere" }}>
                        {entry.subject ?? shortened(textsOf(entry.blocks).join(" "))}
                      </td>
                      <td data-label={t("whoUses")}>{t(entry.shared ? "everyone" : "onlyMe")}</td>
                      <td data-label={t("changed")}>
                        {t("changedBy", { date: format.dateTime(entry.updatedAt), name: entry.updatedBy })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableBox>
          ) : (
            <EmptyState title={t("empty")} body={t("emptyBody")} action={create} />
          )
        }
      </QueryState>
    </>
  );
}
