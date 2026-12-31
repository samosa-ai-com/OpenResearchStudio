import { useParams } from "react-router-dom";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { RUN_CHECKS_TEST_ID, runChecksPrompt } from "./submission/labels";
import { Checks } from "./submission/Checks";
import { Checklists } from "./submission/Checklists";
import { ForAiTools } from "./submission/ForAiTools";
import { Journal } from "./submission/Journal";
import { Reviews } from "./submission/Reviews";
import { ZipFile } from "./submission/ZipFile";

function SubmissionPageInner({ slug }: { slug: string }) {
  return (
    <div className="max-w-5xl space-y-10">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <h1
          data-focus="page"
          tabIndex={-1}
          className="text-2xl font-semibold tracking-tight focus:outline-none"
        >
          Submission
        </h1>
        <AgentPromptButton
          prompt={runChecksPrompt(slug)}
          label="Ask your agent to check it"
          testId={RUN_CHECKS_TEST_ID}
        />
      </div>
      <Journal slug={slug} />
      <Checklists slug={slug} />
      <Checks slug={slug} />
      <Reviews slug={slug} />
      <ZipFile slug={slug} />
      <ForAiTools slug={slug} />
    </div>
  );
}

export default function SubmissionPage() {
  const { slug } = useParams();
  if (!slug) return null;
  return <SubmissionPageInner key={slug} slug={slug} />;
}
