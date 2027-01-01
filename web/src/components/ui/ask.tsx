/* eslint-disable react-refresh/only-export-components */
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDialog } from "@/lib/useDialog";

/*
 * In-app replacements for window.confirm and window.prompt. AskViewport is mounted once, in App.
 * Without it every question is answered "no", so nothing is ever done unasked.
 */

interface Question {
  title: string;
  body?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  input?: { label: string; required?: boolean };
}

interface PendingQuestion extends Question {
  id: number;
  answer: (value: string | null) => void;
}

let show: ((question: PendingQuestion) => void) | null = null;
let nextId = 1;

function ask(question: Question): Promise<string | null> {
  return new Promise((resolve) => {
    if (show) show({ ...question, id: nextId++, answer: resolve });
    else resolve(null);
  });
}

/** Resolves to true only when the person presses the confirm button. */
export function askToConfirm(question: Omit<Question, "input">): Promise<boolean> {
  return ask(question).then((value) => value !== null);
}

/** Resolves to the trimmed text, or null when the person backs out. */
export function askForText(
  question: Question & { input: NonNullable<Question["input"]> }
): Promise<string | null> {
  return ask(question).then((value) => value?.trim() ?? null);
}

/** For useDialog's confirmDiscard: Escape on a form in which something was typed. */
export function askToDiscard(): Promise<boolean> {
  return askToConfirm({
    title: "Discard what you typed?",
    body: "It has not been saved.",
    confirmLabel: "Discard",
    cancelLabel: "Keep editing",
    danger: true,
  });
}

function AskDialog({ question, onDone }: { question: PendingQuestion; onDone: () => void }) {
  const id = useId();
  const [text, setText] = useState("");
  const finish = (value: string | null) => {
    question.answer(value);
    onDone();
  };
  const dialogRef = useDialog({ open: true, onClose: () => finish(null) });
  const blocked = Boolean(question.input?.required) && !text.trim();

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={question.body ? `${id}-body` : undefined}
      data-testid="ask-dialog"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 focus:outline-none"
      onClick={(e) => {
        if (e.target === e.currentTarget) finish(null);
      }}
    >
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          e.stopPropagation();
          if (!blocked) finish(text);
        }}
        className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-2xl"
      >
        <div className="space-y-1.5">
          <h2 id={`${id}-title`} className="break-words text-base font-semibold">
            {question.title}
          </h2>
          {question.body && (
            <div id={`${id}-body`} className="text-sm text-muted-foreground">
              {question.body}
            </div>
          )}
        </div>
        {question.input && (
          <div className="space-y-1.5">
            <label htmlFor={`${id}-input`} className="block text-xs font-medium">
              {question.input.label}
            </label>
            <Input
              id={`${id}-input`}
              data-autofocus
              required={question.input.required}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {/* The safe answer gets the focus, so a stray Enter never deletes anything. */}
          <Button
            type="button"
            variant="outline"
            data-autofocus={question.input ? undefined : true}
            onClick={() => finish(null)}
          >
            {question.cancelLabel ?? "Cancel"}
          </Button>
          <Button
            type="submit"
            variant={question.danger ? "destructive" : "default"}
            disabled={blocked}
          >
            {question.confirmLabel}
          </Button>
        </div>
      </form>
    </div>,
    document.body
  );
}

export function AskViewport() {
  const [questions, setQuestions] = useState<PendingQuestion[]>([]);
  useEffect(() => {
    show = (question) => setQuestions((prev) => [...prev, question]);
    return () => {
      show = null;
    };
  }, []);
  const current = questions[0];
  if (!current) return null;
  return (
    <AskDialog
      key={current.id}
      question={current}
      onDone={() => setQuestions((prev) => prev.filter((q) => q.id !== current.id))}
    />
  );
}
