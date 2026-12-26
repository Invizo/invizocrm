"use client";

import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { Field } from "@/components/invizo/ui/field";
import { LoadError } from "@/components/invizo/ui/load-error";
import { Modal } from "@/components/invizo/ui/modal";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { DialogActions } from "@/components/settings/dialog-actions";
import { messageOf, request, RequestError } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { PhotoView } from "@/lib/properties/photos";

const PROBLEMS = ["too_large", "wrong_type", "unreadable", "missing"] as const;
type Sending = { key: number; file: File; error: string | null };
let lastKey = 0;
/** The cover and one row. The rest would push the status out of sight. */
const FEW = 4;

/** All photos of a property. Several can be sent at once, and one that fails does not stop the others. */
export function PhotosCard({ propertyId, mayEdit }: { propertyId: string; mayEdit: boolean }) {
  const t = useT("properties");
  const c = useT("common");
  const path = `/api/properties/${propertyId}/photos`;
  const input = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState<Sending[]>([]);
  // Places are given out one after the other, so the photos keep the order they were chosen in.
  const turn = useRef<Promise<unknown>>(Promise.resolve());
  const [all, setAll] = useState(false);
  const [over, setOver] = useState(false);
  const [dragged, setDragged] = useState<string | null>(null);
  const [describing, setDescribing] = useState<PhotoView | null>(null);
  const query = useQuery({
    queryKey: ["photos", propertyId],
    queryFn: async () => (await request<{ photos: PhotoView[] }>(path)).photos,
    // The worker makes the sizes in the background, so look again until all are done.
    refetchInterval: (entry) => (entry.state.data?.some((photo) => photo.status === "PROCESSING") ? 2000 : false),
  });
  const refresh = [
    ["photos", propertyId],
    ["property-log", propertyId],
    ["records", "properties"],
  ];
  const order = useSave((ids: string[]) => request(path, { method: "PUT", body: { ids } }), { refresh });
  const change = useSave(
    ({ id, ...body }: { id: string; floorPlan?: boolean }) => request(`/api/photos/${id}`, { method: "PATCH", body }),
    { refresh },
  );
  const remove = useSave((id: string) => request(`/api/photos/${id}`, { method: "DELETE" }), { refresh });
  // An address was given out, but the bytes never came.
  const photos = query.data?.filter((photo) => photo.status !== "UPLOADING");

  const sendOne = async ({ key, file }: Sending) => {
    setSending((now) => now.map((entry) => (entry.key === key ? { ...entry, error: null } : entry)));
    let started: string | null = null;
    try {
      const place = turn.current.then(() =>
        request<{ id: string; fileId: string; uploadUrl: string }>(path, { body: { name: file.name, size: file.size } }),
      );
      turn.current = place.catch(() => null);
      const { id, fileId, uploadUrl } = await place;
      started = id;
      const sent = await fetch(uploadUrl, { method: "PUT", body: file });
      if (!sent.ok) throw new Error("upload");
      await request(`/api/files/${fileId}`, { method: "POST" });
      setSending((now) => now.filter((entry) => entry.key !== key));
    } catch (error) {
      if (started) await request(`/api/photos/${started}`, { method: "DELETE" }).catch(() => null);
      const message = error instanceof RequestError && error.status < 500 ? messageOf(error) : t("problem_failed");
      setSending((now) => now.map((entry) => (entry.key === key ? { ...entry, error: message } : entry)));
    }
  };
  const send = async (files: Iterable<File>) => {
    const added = [...files].map((file) => ({ key: ++lastKey, file, error: null }));
    setSending((now) => [...now, ...added]);
    setAll(true);
    // Three at a time, in the order they were chosen.
    const waiting = [...added];
    await Promise.all(
      [0, 1, 2].map(async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          await sendOne(next);
          await query.refetch();
        }
      }),
    );
  };

  const move = (id: string, to: number) => {
    const ids = photos!.map((photo) => photo.id).filter((entry) => entry !== id);
    ids.splice(to, 0, id);
    void order.run(ids);
  };
  const problem = (photo: PhotoView) =>
    t(`problem_${PROBLEMS.find((entry) => entry === photo.problem) ?? "unreadable"}` as "problem_missing");

  return (
    <Card id="photos">
      <CardHeader
        actions={
          mayEdit ? (
            <>
              <input
                ref={input}
                type="file"
                multiple
                hidden
                accept="image/jpeg,image/png,image/webp,image/avif"
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])];
                  event.target.value = "";
                  void send(files);
                }}
              />
              <button type="button" className="shell-btn" data-size="sm" onClick={() => input.current?.click()}>
                {t("photosAdd")}
              </button>
            </>
          ) : null
        }
      >
        {t("photosTitle")}
      </CardHeader>
      <div
        className="photos"
        data-over={over || undefined}
        onDragOver={(event) => {
          if (!mayEdit || !event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          if (!mayEdit || !event.dataTransfer.files.length) return;
          event.preventDefault();
          setOver(false);
          void send(event.dataTransfer.files);
        }}
      >
        {query.isError && !photos ? (
          <LoadError message={c("loadFailed", { what: t("photosTitle") })} onRetry={() => void query.refetch()} />
        ) : !photos ? (
          <p role="status">{c("loading")}</p>
        ) : photos.length === 0 && sending.length === 0 ? (
          <p className="muted">{t(mayEdit ? "photosEmpty" : "photosReadOnly")}</p>
        ) : (
          <ul className="photos-grid">
            {photos.slice(0, all ? undefined : FEW).map((photo, index) => {
              const name = photo.description || t("photoNumber", { number: index + 1 });
              return (
                <li
                  key={photo.id}
                  className="photo"
                  data-cover={index === 0 || undefined}
                  data-dragged={dragged === photo.id || undefined}
                  draggable={mayEdit}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", name);
                    setDragged(photo.id);
                  }}
                  onDragEnd={() => setDragged(null)}
                  onDragOver={(event) => {
                    if (!dragged || dragged === photo.id) return;
                    event.preventDefault();
                  }}
                  onDrop={(event) => {
                    if (!dragged || dragged === photo.id) return;
                    event.preventDefault();
                    move(dragged, index);
                    setDragged(null);
                  }}
                >
                  {photo.urls ? (
                    <a href={photo.urls.large.url} target="_blank" rel="noreferrer" aria-label={t("photoFull", { name })}>
                      {/* The sizes were made when the photo was uploaded. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={index === 0 ? photo.urls.medium.url : photo.urls.small.url}
                        alt=""
                        width={photo.urls.medium.width}
                        height={photo.urls.medium.height}
                        draggable={false}
                      />
                    </a>
                  ) : (
                    <p className="photo-note" role={photo.status === "REJECTED" ? "alert" : "status"}>
                      <strong>{photo.name}</strong>
                      {photo.status === "REJECTED" ? problem(photo) : t("photoChecking")}
                    </p>
                  )}
                  <div className="photo-foot">
                    <span className="photo-name">
                      {index === 0 ? (
                        <strong>{t("photoCover")}</strong>
                      ) : photo.floorPlan ? (
                        <strong>{t("photoPlan")}</strong>
                      ) : null}
                      {photo.description ? <span className="muted">{photo.description}</span> : null}
                    </span>
                    {mayEdit ? (
                      <RowMenu
                        label={c("moreActions", { name })}
                        actions={[
                          ...(photo.urls ? [{ label: t("photoDescribe"), onSelect: () => setDescribing(photo) }] : []),
                          ...(index > 0 ? [{ label: t("photoMakeCover"), onSelect: () => move(photo.id, 0) }] : []),
                          ...(index > 1 ? [{ label: t("photoEarlier"), onSelect: () => move(photo.id, index - 1) }] : []),
                          ...(index < photos.length - 1
                            ? [{ label: t("photoLater"), onSelect: () => move(photo.id, index + 1) }]
                            : []),
                          ...(photo.urls
                            ? [
                                {
                                  label: t(photo.floorPlan ? "photoIsPhoto" : "photoIsPlan"),
                                  onSelect: () => void change.run({ id: photo.id, floorPlan: !photo.floorPlan }),
                                },
                              ]
                            : []),
                          {
                            label: t("photoDelete"),
                            danger: true,
                            onSelect: async () => {
                              if (photo.status === "REJECTED" || (await askFirst(t("photoDeleteQuestion"), t("photoDelete"))))
                                void remove.run(photo.id);
                            },
                          },
                        ]}
                      />
                    ) : null}
                  </div>
                </li>
              );
            })}
            {sending.map((entry) => (
              <li key={entry.key} className="photo">
                <p className="photo-note" role={entry.error ? "alert" : "status"}>
                  <strong>{entry.error ? entry.file.name : t("photoSending", { name: entry.file.name })}</strong>
                  {entry.error}
                </p>
                {entry.error ? (
                  <div className="photo-foot">
                    <button
                      type="button"
                      className="shell-btn"
                      data-size="sm"
                      onClick={() => void sendOne(entry).then(() => query.refetch())}
                    >
                      {t("photoRetry")}
                    </button>
                    <button
                      type="button"
                      className="shell-btn"
                      data-size="sm"
                      data-variant="ghost"
                      onClick={() => setSending((now) => now.filter((other) => other.key !== entry.key))}
                    >
                      {t("photoDrop")}
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {!all && photos && photos.length > FEW ? (
          <button type="button" className="shell-btn photos-all" data-size="sm" onClick={() => setAll(true)}>
            {t("photosAll", { count: photos.length })}
          </button>
        ) : null}
        {all && mayEdit && photos && photos.length > 1 ? <p className="muted photos-hint">{t("photosHint")}</p> : null}
      </div>
      {describing ? <Describe photo={describing} refresh={refresh} onClose={() => setDescribing(null)} /> : null}
    </Card>
  );
}

function Describe({ photo, refresh, onClose }: { photo: PhotoView; refresh: string[][]; onClose: () => void }) {
  const t = useT("properties");
  const [text, setText] = useState(photo.description ?? "");
  const save = useSave(
    () => request(`/api/photos/${photo.id}`, { method: "PATCH", body: { description: text.trim() || null } }),
    { quiet: true, refresh, onDone: onClose },
  );
  return (
    <Modal title={t("photoDescribeTitle")} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <Field
          label={t("photoDescribeLabel")}
          hint={t("photoDescribeHint")}
          error={save.fields.description ?? save.error?.message}
        >
          {(ids) => (
            <textarea
              {...ids}
              className="ui-input"
              maxLength={300}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          )}
        </Field>
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}
