import { DemoBar } from "@/components/demo/demo-bar";
import { isDemo } from "@/lib/demo/page";

/** Pages for visitors. They belong to the agency, so the product's own name does not appear. Each page brings its language. */
export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {(await isDemo()) ? <DemoBar /> : null}
      {children}
    </>
  );
}
