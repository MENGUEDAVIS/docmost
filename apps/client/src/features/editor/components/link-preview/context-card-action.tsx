import {
  ActionIcon,
  Button,
  Group,
  Modal,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import { IconTextPlus } from "@tabler/icons-react";
import type { Node } from "@tiptap/pm/model";
import { useEditorState } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getSelectedLinkDisplay } from "@/features/editor/utils/link-display";
import { suggestCardDescription } from "@/features/link-preview/services/link-preview-service";
import type { EditorMenuProps } from "../table/types/types";
import { LINK_PREVIEW_NODES } from "./link-preview-display";
import classes from "../integration-link/integration-paste-menu.module.css";

type Props = EditorMenuProps & { pos: number; url: string };

export function ContextCardAction({ editor, pos, url }: Props) {
  const { t } = useTranslation();
  const [card, setCard] = useState<Node | null>(null);
  const [busy, setBusy] = useState(false);
  const [suggestion, setSuggestion] = useState<string | null>();
  const request = useRef<AbortController | null>(null);
  const pageId = (editor.storage as { pageId?: string })?.pageId;
  const eligible = useEditorState({
    editor,
    selector: ({ editor }) => {
      const node = editor?.state.doc.nodeAt(pos);
      return (
        node?.type.name === LINK_PREVIEW_NODES.card &&
        node.attrs.url === url &&
        !!node.attrs.title &&
        !node.attrs.description
      );
    },
  });

  function current() {
    if (!card || editor.isDestroyed || !editor.isEditable) return false;
    const target = getSelectedLinkDisplay(editor, LINK_PREVIEW_NODES);
    return (
      target?.current === "card" &&
      target.source.pos === pos &&
      target.url === url &&
      editor.state.doc.nodeAt(pos) === card &&
      (editor.storage as { pageId?: string })?.pageId === pageId
    );
  }

  function close() {
    request.current?.abort();
    request.current = null;
    setCard(null);
    setBusy(false);
    setSuggestion(undefined);
  }

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (card && !eligible) close();
  }, [card, eligible]);

  if (
    !pageId ||
    !eligible ||
    !/^https:\/\/[a-z0-9.-]+\.[a-z]+\/[a-zA-Z0-9_./~-]*$/.test(url)
  )
    return null;

  async function lookup() {
    if (request.current) return;
    if (!current()) return close();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    const text = await suggestCardDescription(
      { pageId, url, title: card.attrs.title },
      controller.signal,
    ).catch(() => null);
    if (controller.signal.aborted) return;
    request.current = null;
    setBusy(false);
    setSuggestion(current() ? text : null);
  }

  function apply() {
    if (current() && suggestion) {
      // Only the accepted description is shared. Do not update the URL query cache.
      editor.view.dispatch(
        editor.state.tr.setNodeAttribute(pos, "description", suggestion),
      );
    }
    close();
  }

  const label = t("Suggest a description with Context.dev");
  return (
    <>
      <Tooltip label={label} withArrow withinPortal={false}>
        <ActionIcon
          aria-label={label}
          variant="subtle"
          color="gray"
          size={32}
          className={classes.actionButton}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setCard(editor.state.doc.nodeAt(pos))}
        >
          <IconTextPlus size={18} stroke={1.75} aria-hidden="true" />
        </ActionIcon>
      </Tooltip>
      <Modal opened={!!card} onClose={close} title={label} centered>
        <Stack>
          <Text size="sm" style={{ overflowWrap: "anywhere" }}>
            {url}
          </Text>
          {suggestion === undefined ? (
            <Text>
              {t(
                "Send this public URL to Context.dev using your server’s credits? Only saved cards approved by your administrator are eligible. Canceling after sending may still use credits.",
              )}
            </Text>
          ) : suggestion ? (
            <>
              <Text>{suggestion}</Text>
              <Text size="sm">
                {t(
                  "Adding this description makes it visible to everyone who can read this page.",
                )}
              </Text>
            </>
          ) : (
            <Text role="status">
              {t(
                "No description available. Check that the card is saved and approved for this lookup.",
              )}
            </Text>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>
              {t("Cancel")}
            </Button>
            {suggestion === undefined ? (
              <Button loading={busy} onClick={lookup}>
                {t("Send URL")}
              </Button>
            ) : suggestion ? (
              <Button onClick={apply}>{t("Add description")}</Button>
            ) : null}
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
