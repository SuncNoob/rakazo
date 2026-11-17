import { Trans, useLingui } from "@lingui/react/macro";
import type { CloudComputer, CloudComputerList } from "@rakazo/contracts";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  NativeSelect,
  NativeSelectOption,
  SwitchField,
} from "@rakazo/ui-web";
import { Monitor, Plus } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { rpc } from "../lib/rpc";
import { errorText } from "../lib/user-error";
import { TextField, useFieldLabel } from "./ComputerProviderSettings";
import { ConfirmDialog } from "./ConfirmDialog";

type Draft = {
  /** The cloud computer being changed; missing while adding one. */
  id?: string;
  shared: boolean;
  name: string;
  provider: string;
  values: Record<string, string>;
};

const tileClass =
  "flex h-full min-h-28 w-full flex-col items-center gap-2 rounded-lg border border-border px-2 py-3 text-center";

/**
 * The cloud computers bots can choose: each account's own and those admins share with every
 * account. A tile each, then one to add another.
 */
export function CloudComputerSettings() {
  const { t } = useLingui();
  const fieldLabel = useFieldLabel();
  const ids = useId();
  const [list, setList] = useState<CloudComputerList | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, setPending] = useState<"save" | "delete" | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    rpc.computerProvider.cloud
      .list()
      .then((next) => {
        if (alive) setList(next);
      })
      .catch((caught: unknown) => {
        if (alive) setLoadError(errorText(caught, t`Could not load computer settings`));
      });
    return () => {
      alive = false;
    };
  }, [t]);

  if (!list) {
    return loadError ? (
      <p role="alert" className="mt-3 text-body-sm text-destructive">
        {loadError}
      </p>
    ) : null;
  }
  // Those deployments run every computer on their own provider.
  if (!list.available) return null;

  const editing = draft?.id ? list.computers.find((computer) => computer.id === draft.id) : null;
  const descriptor = draft
    ? list.providers.find((provider) => provider.id === draft.provider)
    : null;
  const set = (patch: Partial<Draft>) => setDraft((current) => current && { ...current, ...patch });
  const open = (next: Draft) => {
    setError(null);
    setDraft(next);
  };
  const nameOf = (computer: CloudComputer) => computer.name || t`Cloud computer`;

  async function save() {
    if (!draft || pending) return;
    setPending("save");
    setError(null);
    try {
      setList(
        await rpc.computerProvider.cloud.save({
          id: draft.id,
          shared: draft.shared,
          name: draft.name,
          provider: draft.provider,
          values: draft.values,
        }),
      );
      setDraft(null);
    } catch (caught) {
      setError(errorText(caught, t`Could not save computer settings`));
    } finally {
      setPending(null);
    }
  }

  async function remove() {
    if (!draft?.id || pending) return;
    setPending("delete");
    setError(null);
    try {
      setList(await rpc.computerProvider.cloud.remove({ id: draft.id }));
      setConfirmDelete(false);
      setDraft(null);
    } catch (caught) {
      setError(errorText(caught, t`Could not delete the cloud computer`));
      setConfirmDelete(false);
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="mt-4" data-testid="cloud-computer-settings">
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-2">
        {list.computers.map((computer) => {
          const tile = (
            <>
              <span className="flex size-10 items-center justify-center rounded-lg bg-muted text-foreground">
                <Monitor className="size-5" aria-hidden="true" />
              </span>
              <span className="w-full truncate text-body-sm text-foreground">
                {nameOf(computer)}
              </span>
              {list.defaultId === computer.id ? (
                <Badge variant="secondary">
                  <Trans>Default</Trans>
                </Badge>
              ) : computer.shared ? (
                <Badge variant="outline">
                  <Trans>Shared</Trans>
                </Badge>
              ) : null}
            </>
          );
          return (
            <li key={computer.id} data-testid={`cloud-computer-${computer.id}`}>
              {computer.editable ? (
                <button
                  type="button"
                  className={`${tileClass} transition-colors hover:bg-muted`}
                  onClick={() =>
                    open({
                      id: computer.id,
                      shared: computer.shared,
                      name: computer.name,
                      provider: computer.provider,
                      values: computer.values,
                    })
                  }
                >
                  {tile}
                </button>
              ) : (
                <div className={tileClass}>{tile}</div>
              )}
            </li>
          );
        })}
        {list.providers.length > 0 ? (
          <li>
            <button
              type="button"
              aria-label={t`Add cloud computer`}
              data-testid="cloud-computer-add"
              className={`${tileClass} justify-center border-dashed text-muted-foreground transition-colors hover:bg-muted hover:text-foreground`}
              onClick={() =>
                open({
                  shared: false,
                  name: "",
                  provider: list.providers[0]?.id ?? "",
                  values: {},
                })
              }
            >
              <Plus className="size-6" aria-hidden="true" />
            </button>
          </li>
        ) : null}
      </ul>
      <Dialog
        open={draft !== null}
        onOpenChange={(next) => {
          if (!next && !pending) setDraft(null);
        }}
      >
        {draft ? (
          <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                {editing ? nameOf(editing) : <Trans>Add cloud computer</Trans>}
              </DialogTitle>
            </DialogHeader>
            <form
              className="grid gap-3"
              data-testid="cloud-computer-form"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <fieldset className="contents" disabled={pending !== null}>
                <TextField
                  label={t`Name`}
                  value={draft.name}
                  onChange={(name) => set({ name })}
                  required
                />
                {!editing && list.providers.length > 1 ? (
                  <Field>
                    <FieldLabel htmlFor={`${ids}-provider`}>
                      <Trans>Provider</Trans>
                    </FieldLabel>
                    <NativeSelect
                      id={`${ids}-provider`}
                      value={draft.provider}
                      onChange={(event) => set({ provider: event.target.value, values: {} })}
                      className="w-full"
                    >
                      {list.providers.map((provider) => (
                        <NativeSelectOption key={provider.id} value={provider.id}>
                          {provider.displayName}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </Field>
                ) : null}
                {descriptor?.fields.map((field) => {
                  // A saved secret goes only to the address it was saved for.
                  const saved =
                    Boolean(editing?.savedSecrets[field.key]) &&
                    !descriptor.fields.some(
                      (candidate) =>
                        candidate.kind === "url" &&
                        draft.values[candidate.key] !== editing?.values[candidate.key],
                    );
                  const change = (value: string) =>
                    set({ values: { ...draft.values, [field.key]: value } });
                  return field.kind === "select" ? (
                    <Field key={field.key}>
                      <FieldLabel htmlFor={`${ids}-${field.key}`}>{fieldLabel(field)}</FieldLabel>
                      <NativeSelect
                        id={`${ids}-${field.key}`}
                        value={draft.values[field.key] ?? ""}
                        onChange={(event) => change(event.target.value)}
                        required={field.required}
                      >
                        <NativeSelectOption value="" />
                        {field.options?.map((option) => (
                          <NativeSelectOption key={option.value} value={option.value}>
                            {option.label}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    </Field>
                  ) : (
                    <TextField
                      key={field.key}
                      label={fieldLabel(field)}
                      value={draft.values[field.key] ?? ""}
                      onChange={change}
                      required={field.required && !saved}
                      secret={field.kind === "secret"}
                      type={field.kind === "url" ? "url" : "text"}
                      placeholder={saved ? t`Saved` : undefined}
                    />
                  );
                })}
                {list.canShare && !editing ? (
                  <SwitchField
                    label={t`Share with everyone`}
                    checked={draft.shared}
                    onCheckedChange={(shared) => set({ shared })}
                    data-testid="cloud-computer-shared"
                  />
                ) : null}
              </fieldset>
              {error ? (
                <p role="alert" className="text-body-sm text-destructive">
                  {error}
                </p>
              ) : null}
              <DialogFooter className="sm:justify-between">
                {editing ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    disabled={pending !== null}
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trans>Delete</Trans>
                  </Button>
                ) : (
                  <span />
                )}
                <Button type="submit" size="sm" disabled={pending !== null || !descriptor}>
                  {pending === "save" ? <Trans>Checking…</Trans> : <Trans>Save</Trans>}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        ) : null}
      </Dialog>
      <ConfirmDialog
        open={confirmDelete}
        onCancel={() => setConfirmDelete(false)}
        title={editing ? t`Delete ${nameOf(editing)}?` : null}
        description={<Trans>Its bots go back to the default computer.</Trans>}
        confirmLabel={<Trans>Delete</Trans>}
        busy={pending !== null}
        onConfirm={() => void remove()}
      />
    </div>
  );
}
