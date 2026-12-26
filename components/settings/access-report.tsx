"use client";

import { useQuery } from "@tanstack/react-query";
import { TableBox } from "@/components/invizo/ui/table-box";
import { Modal } from "@/components/invizo/ui/modal";
import { QueryState } from "@/components/invizo/ui/query-state";
import { LEVEL_ACTIONS, type RecordType } from "@/lib/access/permissions";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";
import type { AccessLine, AccessReport as Report } from "@/lib/workspace/people";
import type { settings } from "@/messages/en/settings";

const COLUMNS = ["create", ...LEVEL_ACTIONS] as const;

/** The combined rights of a person, with the role, team or baseline that gives each one. */
export function AccessReport({ person, onClose }: { person: { id: string; name: string }; onClose: () => void }) {
  const t = useT("settings");
  const query = useQuery({
    queryKey: ["people", person.id, "access"],
    queryFn: () => request<Report>(`/api/people/${person.id}/access`),
  });
  const right = (line: AccessLine | undefined) => (
    <>
      {t(`level_${line?.value ?? "no"}` as keyof typeof settings)}
      {line?.from.length ? <span className="access-from">{line.from.join(", ")}</span> : null}
    </>
  );
  return (
    <Modal title={t("accessTitle", { name: person.name })} onClose={onClose} maxWidth={940}>
      <QueryState query={query} what={t("accessWhat")}>
        {(report) =>
          report.admin ? (
            <p style={{ margin: 0 }}>{t("accessAdmin", { name: person.name })}</p>
          ) : (
            <div className="access-report">
              <p className="ui-hint">{t("accessBody")}</p>
              <TableBox>
                <table className="shell-table crm-table role-levels">
                  <thead>
                    <tr>
                      <th scope="col">{t("recordType")}</th>
                      {COLUMNS.map((action) => (
                        <th key={action} scope="col">
                          {t(`action_${action}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.records.map(({ type, rights }) => (
                      <tr key={type}>
                        <th scope="row">{t(`record_${type as RecordType}`)}</th>
                        {COLUMNS.map((action) => (
                          <td key={action} data-label={t(`action_${action}`)}>
                            {right(rights.find((line) => line.name === action))}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableBox>
              <dl className="access-more">
                {report.permissions.map((line) => (
                  <div key={line.name}>
                    <dt>{t(`permission_${line.name}` as keyof typeof settings)}</dt>
                    <dd>{right(line)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )
        }
      </QueryState>
    </Modal>
  );
}
