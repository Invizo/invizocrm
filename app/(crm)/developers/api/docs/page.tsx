import type { Metadata } from "next";
import Link from "next/link";
import { NoAccess } from "@/components/crm/page-state";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { getCrmContext } from "@/lib/access/context";
import { API_VERSION, REQUEST_KEY_HEADER } from "@/lib/api/choices";
import { describeApi } from "@/lib/api/describe";
import { API_LIMITS } from "@/lib/api/keys";
import { developerPages } from "@/lib/developers/pages";
import { getT } from "@/lib/i18n/server";
import { PAGE_SIZE } from "@/lib/records/engine";
import { settings } from "@/lib/settings/env";
import { RECORD_EVENTS, WEBHOOK_EVENTS } from "@/lib/support/event-types";

export const metadata: Metadata = { title: "API documentation" };

type Schema = {
  $ref?: string;
  type?: string;
  format?: string;
  enum?: unknown[];
  anyOf?: Schema[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
};
type Parameter = { name: string; in: string; required?: boolean; description?: string };
type Operation = {
  summary: string;
  description?: string;
  parameters?: Parameter[];
  requestBody?: { content: { "application/json": { schema: Schema } } };
};

/** What a field holds, in a few words: `text`, `date`, one of its options, or a list of those. */
function kindOf(schema: Schema): string {
  if (schema.anyOf)
    return schema.anyOf
      .filter((one) => one.type !== "null")
      .map(kindOf)
      .join(" or ");
  if (schema.enum) return schema.enum.map(String).join(", ");
  if (schema.type === "array") return `list of ${schema.items ? kindOf(schema.items) : "values"}`;
  if (schema.format) return schema.format;
  return schema.type === "string" ? "text" : (schema.type ?? "any value");
}

/** Readable documentation of the running version, made from the same description a program reads. */
export default async function ApiDocsPage() {
  const context = await getCrmContext();
  if (!(await developerPages(context)).includes("api")) return <NoAccess />;
  const t = await getT("developers");
  const address = settings().APP_URL.replace(/\/$/, "");
  const description = describeApi(address) as {
    paths: Record<string, Record<string, Operation>>;
    components: { schemas: Record<string, Schema> };
  };
  const schemaOf = (operation?: Operation): Schema | undefined => {
    const schema = operation?.requestBody?.content["application/json"].schema;
    return schema?.$ref ? description.components.schemas[schema.$ref.split("/").pop() ?? ""] : schema;
  };
  const resources = Object.entries(description.paths).filter(([path]) => path !== "/" && !path.includes("{"));
  const base = `${address}/api/${API_VERSION}`;
  const basics = [
    [t("docsKeyHead"), t("docsKey")],
    [t("docsLimitHead"), t("docsLimit", API_LIMITS)],
    [t("docsPagesHead"), t("docsPages", { size: PAGE_SIZE })],
    [t("docsRepeatHead"), t("docsRepeat", { header: REQUEST_KEY_HEADER })],
    [t("docsErrorsHead"), t("docsErrors")],
    [t("docsVersionHead"), t("docsVersion")],
  ];
  return (
    <>
      <PageHeader title={t("docsTitle")} subtitle={t("docsBody", { version: API_VERSION })} />
      <p>
        <Link href="/developers/api" className="link">
          {t("docsBack")}
        </Link>
      </p>
      <Card>
        <CardHeader>{t("docsBasics")}</CardHeader>
        <div className="ui-card-body dev-how">
          <pre className="dev-sample" tabIndex={0}>{`curl "${base}/leads?page=1" \\\n  -H "Authorization: Bearer YOUR_KEY"`}</pre>
        </div>
        <dl className="dev-guide">
          {basics.map(([head, body]) => (
            <div key={head}>
              <dt>{head}</dt>
              <dd>{body}</dd>
            </div>
          ))}
        </dl>
      </Card>
      {resources.map(([path, operations]) => {
        const single = description.paths[`${path}/{id}`];
        const filters = operations.get?.parameters ?? [];
        const input = schemaOf(operations.post);
        const calls: [string, string, Operation | undefined][] = [
          ["GET", path, operations.get],
          ["POST", path, operations.post],
          ["GET", `${path}/{id}`, single?.get],
          ["PATCH", `${path}/{id}`, single?.patch],
          ["DELETE", `${path}/{id}`, single?.delete],
        ];
        return (
          <Card key={path} id={path.slice(1)}>
            <CardHeader>{path.slice(1).replace(/^./, (letter) => letter.toUpperCase())}</CardHeader>
            <dl className="dev-guide">
              {calls.map(([method, address, operation]) =>
                operation ? (
                  <div key={method + address}>
                    <dt>
                      <code className="dev-code">
                        {method} {address}
                      </code>
                    </dt>
                    <dd>
                      {operation.summary}. {operation.description}
                    </dd>
                  </div>
                ) : null,
              )}
            </dl>
            {filters.length ? (
              <details className="dev-older">
                <summary>{t("docsFilters")}</summary>
                <dl className="dev-guide">
                  {filters.map((filter) => (
                    <div key={filter.name}>
                      <dt>
                        <code className="dev-code">{filter.name}</code> {filter.required ? `(${t("docsRequired")})` : ""}
                      </dt>
                      <dd>{filter.description}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            ) : null}
            {input?.properties ? (
              <details className="dev-older">
                <summary>{t("docsWrite")}</summary>
                <dl className="dev-guide">
                  {Object.entries(input.properties).map(([name, schema]) => (
                    <div key={name}>
                      <dt>
                        <code className="dev-code">{name}</code> {input.required?.includes(name) ? `(${t("docsRequired")})` : ""}
                      </dt>
                      <dd>{kindOf(schema)}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            ) : null}
          </Card>
        );
      })}
      <Card id="webhooks">
        <CardHeader>{t("docsHooksHead")}</CardHeader>
        <div className="ui-card-body dev-how">
          <p>{t("docsHookSend")}</p>
          <p>{t("docsHookHeaders")}</p>
          <p>{t("docsHookCheck")}</p>
          <p>{t("docsHookTries")}</p>
          <p>{t("docsHookList")}:</p>
          <p>
            <code className="dev-code">{[...RECORD_EVENTS, ...WEBHOOK_EVENTS.map((event) => event.type)].join(", ")}</code>
          </p>
        </div>
      </Card>
    </>
  );
}
