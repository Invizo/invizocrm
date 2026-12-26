export type HelpListData = {
  websiteId: number;
  websiteName: string;
  publicUrl: string;
  collections: { id: string; title: string }[];
  articles: {
    id: string;
    title: string;
    collection: string | null;
    status: "DRAFT" | "PUBLISHED";
    botEnabled: boolean;
    updatedAt: string;
    feedback: number;
    unfinished: boolean;
  }[];
  gaps: { query: string; searches: number }[];
};

export type HelpEditorData = {
  websiteId: number;
  collections: { id: string; title: string }[];
  article: {
    id: string;
    title: string;
    body: string;
    collectionId: string | null;
    status: "DRAFT" | "PUBLISHED";
    botEnabled: boolean;
    helpful: number | null;
    votes: number;
  } | null;
  publicUrl: string | null;
  initialTitle: string;
};
