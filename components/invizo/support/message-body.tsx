"use client";

import { useId, useState } from "react";
import { MessageText } from "@/components/invizo/support/message-text";
import { useT } from "@/lib/i18n/client";
import { isLongMessage } from "@/lib/support/message-format";

/**
 * The text of a message in the inbox: paragraphs, lists, bold, code and links instead of one run of text.
 * A long message is folded to its first lines until the agent asks for the rest.
 */
export function MessageBody({ body }: { body: string }) {
  const t = useT("support");
  const long = isLongMessage(body);
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <div id={id} className="support-body" dir="auto" data-folded={long && !open ? "true" : undefined}>
        <MessageText body={body} />
      </div>
      {long ? (
        <button
          type="button"
          className="support-body-more"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? t("messageShowLess") : t("messageShowMore")}
        </button>
      ) : null}
    </>
  );
}
