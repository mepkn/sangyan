import { useConvexAuth, useQuery } from "convex/react";
import { BrowserRouter, Route, Routes } from "react-router";
import { api } from "@convex/_generated/api";
import { Shell } from "@/components/Shell";
import { Spinner } from "@/components/ui/spinner";
import { HomePage } from "@/pages/HomePage";
import { SignInPage } from "@/pages/SignInPage";
import { TopicPage } from "@/pages/TopicPage";

/**
 * Notes are private to each account: signed-out visitors (and signed-in users whose
 * email has left the allowlist) see only the sign-in screen.
 */
function Gate() {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const viewer = useQuery(api.nodes.viewer);
  if (isLoading || (isAuthenticated && viewer === undefined)) {
    return (
      <div className="grid h-full place-items-center">
        <Spinner className="size-5 text-muted-foreground" />
      </div>
    );
  }
  if (!viewer?.canEdit) return <SignInPage />;
  return (
    <Shell>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/:slug" element={<TopicPage />} />
        <Route path="/:slug/:pageId" element={<TopicPage />} />
      </Routes>
    </Shell>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Gate />
    </BrowserRouter>
  );
}
