import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { List, ListItem } from '@astryxdesign/core/List';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Popover } from '@astryxdesign/core/Popover';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import { VStack } from '@astryxdesign/core/VStack';
import { Theme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  FolderOpen,
  Minus,
  MoveHorizontal,
  PanelRight,
  Plus,
  Settings as Gear,
} from 'lucide-react';
import type { BookMeta } from '../store/books.ts';
import type { Settings } from '../store/settings.ts';
import { Demo } from './demo.tsx';

interface State {
  title: string | null;
  books: BookMeta[];
  notice?: string;
  grant?: { label: string; run(): void };
  page: number;
  count: number;
  settings: Settings;
  options: boolean;
  dialog: 'settings' | 'whole-book' | null;
  estimate: string;
  status: string;
  failed: boolean;
  crawling: boolean;
  canRead: boolean;
  needsKey: boolean;
}
interface Actions {
  home(): void;
  go(page: number): void;
  zoomIn(): void;
  zoomOut(): void;
  fit(): void;
  read(): void;
  start(): void;
  save(settings: Settings): void;
}

export function createShell(settings: Settings, actions: Actions) {
  const root = createRoot(document.getElementById('app')!);
  let state: State = {
    title: null,
    books: [],
    page: 1,
    count: 0,
    settings,
    options: false,
    dialog: null,
    estimate: '',
    status: '',
    failed: false,
    crawling: false,
    canRead: false,
    needsKey: false,
  };
  function update(patch: Partial<State>) {
    state = { ...state, ...patch };
    root.render(
      <Theme theme={neutralTheme} mode="system">
        <Shell state={state} update={update} actions={actions} />
      </Theme>,
    );
  }
  return {
    update,
    get busy() {
      return state.options || !!state.dialog;
    },
  };
}

type Update = (patch: Partial<State>) => void;

function Shell({ state: s, update, actions: a }: { state: State; update: Update; actions: Actions }) {
  const settings = () => update({ options: false, dialog: 'settings' });
  const close = () => update({ dialog: null });
  const [original, setOriginal] = useState(false);
  const docked = s.settings.boardLayout === 'side-by-side';
  const label = 'Reader options and analysis' + (s.failed || s.crawling ? ' · ' + s.status : '');
  return (
    <>
      <header id="toolbar">
        {s.title === null ? (
          <HStack gap={2} vAlign="center">
            <img src="/icons/icon-128.png" alt="" width="26" height="26" />
            <Text size="lg" weight="bold">Inkboard</Text>
          </HStack>
        ) : (
          <>
            <HStack gap={1} vAlign="center" className="tb-start">
              <IconButton id="home" variant="ghost" label="Back to library" icon={<Icon icon={ChevronLeft} />} onClick={a.home} />
              <Text id="title" weight="medium" maxLines={1} hasTruncateTooltip>
                {s.title}
              </Text>
            </HStack>
            <HStack as="nav" aria-label="Page and zoom" className="tb-reading" gap={1} vAlign="center" hAlign="center">
              <IconButton
                id="prev"
                size="sm"
                variant="ghost"
                label="Previous page"
                icon={<Icon icon={ChevronLeft} />}
                isDisabled={s.page <= 1}
                onClick={() => a.go(s.page - 1)}
              />
              <NumberInput
                id="page-number"
                label="Page"
                isLabelHidden
                size="sm"
                width="3.5rem"
                min={1}
                max={s.count || 1}
                isIntegerOnly
                hasNumberSteppers={false}
                value={s.page}
                onFocus={(e) => e.target.select()}
                onChange={a.go}
              />
              <Text id="page-count" color="secondary" hasTabularNumbers>
                / {s.count}
              </Text>
              <IconButton
                id="next"
                size="sm"
                variant="ghost"
                label="Next page"
                icon={<Icon icon={ChevronRight} />}
                isDisabled={s.page >= s.count}
                onClick={() => a.go(s.page + 1)}
              />
              <Divider orientation="vertical" />
              <IconButton
                id="zoom-out"
                size="sm"
                variant="ghost"
                label="Zoom out"
                icon={<Icon icon={Minus} />}
                onClick={a.zoomOut}
              />
              <IconButton
                id="zoom-fit"
                size="sm"
                variant="ghost"
                label="Fit page width"
                icon={<Icon icon={MoveHorizontal} />}
                onClick={a.fit}
              />
              <IconButton
                id="zoom-in"
                size="sm"
                variant="ghost"
                label="Zoom in"
                icon={<Icon icon={Plus} />}
                onClick={a.zoomIn}
              />
            </HStack>
          </>
        )}
        <HStack hAlign="end" vAlign="center" gap={1}>
          {s.title !== null && (
            <IconButton
              id="board-layout"
              variant="ghost"
              label={docked ? 'Switch to floating board' : 'Dock board'}
              icon={<Icon icon={PanelRight} color={docked ? 'blue' : 'inherit'} />}
              onClick={() => a.save({ ...s.settings, boardLayout: docked ? 'floating' : 'side-by-side' })}
            />
          )}
          {s.title !== null && (
            <Popover
              label="Reader options"
              width={280}
              isOpen={s.options}
              onOpenChange={(options) => update({ options })}
              content={
                <VStack gap={3}>
                  <Heading level={4}>Page analysis</Heading>
                  {s.status && <Text color="secondary">{s.status}</Text>}
                  {s.needsKey && (
                    <Button
                      variant="primary"
                      id="analysis-settings"
                      label={s.settings.apiKey ? 'Check settings' : 'Add OpenRouter key'}
                      onClick={settings}
                    />
                  )}
                  {s.canRead && (
                    <Button variant="primary" id="read-all" label={s.crawling ? 'Pause' : 'Read whole book'} onClick={a.read} />
                  )}
                  <Switch
                    className="original-colors"
                    id="original-colors"
                    label="Original PDF colors"
                    value={original}
                    onChange={(v) => {
                      setOriginal(v);
                      document.body.classList.toggle('original', v);
                    }}
                  />
                </VStack>
              }
            >
              <IconButton
                id="options"
                className={s.failed ? 'failed' : s.crawling ? 'busy' : ''}
                variant="ghost"
                icon={<Icon icon={Ellipsis} />}
                label={label}
              />
            </Popover>
          )}
          <IconButton id="open-settings" label="Settings" icon={<Icon icon={Gear} />} variant="ghost" onClick={settings} />
        </HStack>
      </header>
      <VisuallyHidden>
        <output id="status">{s.status}</output>
      </VisuallyHidden>
      {s.title === null && (
        <VStack as="main" id="shelf" gap={5} maxWidth={960} paddingInline={5}>
          <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
            <VStack gap={1}>
              <Heading level={1}>Library</Heading>
              <Text id="drop-hint" color="secondary">Drop a PDF anywhere to open it.</Text>
            </VStack>
            <Button
              variant="primary"
              size="lg"
              id="pick"
              label="Open PDF"
              icon={<Icon icon={FolderOpen} />}
              onClick={() => document.getElementById('file')!.click()}
            />
          </HStack>
          {s.notice && (
            <Banner
              id="notice"
              status="warning"
              title={s.notice}
              endContent={s.grant && <Button id="grant" variant="secondary" label={s.grant.label} onClick={s.grant.run} />}
            />
          )}
          {s.books.length ? (
            <List id="recent-list" aria-label="Recent books" edge="flush" hasDividers>
              {s.books.map((book) => <BookRow key={book.hash} book={book} />)}
            </List>
          ) : (
            !s.notice && <Demo />
          )}
          {!s.settings.apiKey && (
            <HStack as="footer">
              <Text color="secondary">
                <Link id="add-key" hasUnderline onClick={settings}>
                  Add an OpenRouter key
                </Link>{' '}
                to analyze pages Inkboard can’t read locally.
              </Text>
            </HStack>
          )}
        </VStack>
      )}
      {s.dialog === 'settings' && <SettingsDialog settings={s.settings} save={a.save} close={close} />}
      <Dialog
        padding={5}
        id="whole-book"
        isOpen={s.dialog === 'whole-book'}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        width={440}
      >
        <DialogHeader title="Read the whole book" />
        <VStack gap={4}>
          <Text id="whole-book-estimate">{s.estimate}</Text>
          <Text color="secondary">
            Analysis starts on this page and runs in the background. Pause anytime from Reader options. Completed pages stay
            saved.
          </Text>
          <HStack hAlign="end" gap={2}>
            <Button variant="secondary" label="Cancel" onClick={close} />
            <Button
              variant="primary"
              id="whole-book-start"
              label="Start reading"
              onClick={() => {
                close();
                a.start();
              }}
            />
          </HStack>
        </VStack>
      </Dialog>
    </>
  );
}

const openedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function BookRow({ book }: { book: BookMeta }) {
  const page = book.pageCount ? `Page ${book.lastPage} of ${book.pageCount}` : `Page ${book.lastPage}`;
  const opened = `Opened ${openedDate.format(book.openedAt)}`;
  return (
    <ListItem
      href={`?book=${book.hash}`}
      label={<Text weight="medium" maxLines={2}>{book.name}</Text>}
      aria-label={`${book.name}, ${page}, ${opened}, ${(book.size / 1e6).toFixed(1)} MB`}
      description={opened}
      startContent={<Icon icon={BookOpen} color="secondary" />}
      endContent={
        <Text color="secondary" hasTabularNumbers textWrap="nowrap">
          {page}
        </Text>
      }
    />
  );
}

function SettingsDialog({ settings, save, close }: { settings: Settings; save: Actions['save']; close(): void }) {
  const [key, setKey] = useState(settings.apiKey);
  const [boardLayout, setBoardLayout] = useState(settings.boardLayout);
  const [auto, setAuto] = useState(settings.autoAnalyze);
  const submit = () => {
    save({ apiKey: key.trim(), autoAnalyze: auto, boardLayout });
    close();
  };
  return (
    <Dialog
      padding={5}
      purpose="form"
      id="settings"
      isOpen
      onOpenChange={(open) => {
        if (!open) close();
      }}
      width={460}
    >
      <Layout height="auto" header={<DialogHeader title="Settings" />}>
        <LayoutContent>
          <VStack gap={4}>
            <RadioList
              label="Board layout"
              htmlName="board-layout"
              value={boardLayout}
              onChange={(value) => setBoardLayout(value === 'side-by-side' ? value : 'floating')}
            >
              <RadioListItem
                value="floating"
                label="Floating"
                description="Open a movable board over the PDF when you select a move."
              />
              <RadioListItem
                value="side-by-side"
                label="Side by side"
                description="Keep the board beside the PDF, or below it in a narrow window."
              />
            </RadioList>
            <VStack gap={2}>
              <TextInput
                id="set-key"
                type="password"
                label="OpenRouter API key"
                autoComplete="off"
                hasSpellCheck={false}
                placeholder="sk-or-…"
                value={key}
                onChange={setKey}
                onEnter={submit}
              />
              <Text color="secondary">
                Get a key at{' '}
                <Link href="https://openrouter.ai/keys" target="_blank" rel="noopener">
                  openrouter.ai/keys
                </Link>
                . It stays in this browser.
              </Text>
            </VStack>
            <Switch id="set-auto" label="Analyze pages as I read" value={auto} onChange={setAuto} />
            <Text color="secondary">
              Inkboard reads clear scores and familiar diagrams locally. With a key, it sends text and page images or crops
              to Mistral 5 Nano via OpenRouter when needed. Those requests incur charges. Results are saved in this browser.
            </Text>
            <HStack hAlign="end" gap={2}>
              <Button variant="secondary" label="Cancel" onClick={close} />
              <Button variant="primary" id="set-save" label="Save" onClick={submit} />
            </HStack>
          </VStack>
        </LayoutContent>
      </Layout>
    </Dialog>
  );
}
