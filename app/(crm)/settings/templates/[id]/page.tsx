import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TemplateEditor } from "@/components/crm/templates/template-editor";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";
import { ApiError } from "@/lib/http/errors";
import { readTemplate } from "@/lib/templates/store";

export const metadata: Metadata = { title: "Template" };

export default async function TemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const context = await getCrmContext();
  const template =
    id === "new"
      ? null
      : await readTemplate(context, id).catch((error: unknown) => {
          if (error instanceof ApiError) notFound();
          throw error;
        });
  return <TemplateEditor key={id} template={template} mayShare={maySettings(context.access, "workspace")} />;
}
