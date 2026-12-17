// Rich-text editing for project notes (Wiki Notes, spec §5.1): Tiptap with a small
// toolbar, read and written as markdown so Claude reads it cleanly and the wiki
// export stays plain. NoteBody renders a saved note read-only with the same styles.
import { useEffect, type ReactNode } from 'react';
import { useEditor, useEditorState, EditorContent, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import { Bold, Italic, Heading2, Heading3, List, ListOrdered, ListChecks, Quote, Undo2, Redo2 } from 'lucide-react';

const extensions = (placeholder?: string) => [
  StarterKit.configure({ heading: { levels: [2, 3] }, link: { openOnClick: false, autolink: true } }),
  TaskList,
  TaskItem.configure({ nested: true }),
  Markdown,
  ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
];

export function NoteEditor({
  initialMarkdown,
  onChange,
  placeholder,
  autoFocus,
  compact,
}: {
  initialMarkdown: string;
  onChange: (markdown: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  /** Phone layout (Field Notes): 16 px text so iOS doesn't zoom, grows with the note, fewer buttons. */
  compact?: boolean;
}) {
  const editor = useEditor({
    extensions: extensions(placeholder),
    content: initialMarkdown,
    contentType: 'markdown',
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      attributes: {
        class: compact
          ? 'note-prose min-h-[38vh] px-3.5 py-3 outline-none text-base text-fg'
          : 'note-prose min-h-[280px] max-h-[60vh] overflow-y-auto px-4 py-3 outline-none text-sm text-fg',
        'aria-label': 'Note',
      },
    },
    onUpdate: ({ editor: e }) => onChange(e.getMarkdown()),
  });

  return (
    <div className="border border-border rounded-lg bg-surface-2 focus-within:border-accent transition-colors">
      {editor && <Toolbar editor={editor} compact={compact} />}
      <EditorContent editor={editor} />
    </div>
  );
}

function Toolbar({ editor, compact }: { editor: Editor; compact?: boolean }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      task: e.isActive('taskList'),
      quote: e.isActive('blockquote'),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const chain = () => editor.chain().focus();
  const btn = (label: string, active: boolean, run: () => void, icon: ReactNode, disabled = false) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
      className={`${compact ? 'p-2' : 'p-1.5'} rounded-md transition-colors disabled:opacity-30 ${active ? 'bg-accent/10 text-accent' : 'text-fg-2 hover:bg-surface hover:text-fg'}`}
    >
      {icon}
    </button>
  );
  return (
    <div className="flex items-center gap-0.5 px-2 py-1.5 border-b border-border-soft flex-wrap">
      {btn('Heading', s.h2, () => chain().toggleHeading({ level: 2 }).run(), <Heading2 size={15} />)}
      {btn('Subheading', s.h3, () => chain().toggleHeading({ level: 3 }).run(), <Heading3 size={15} />)}
      <span className="w-px h-4 bg-border mx-1" />
      {btn('Bold (Ctrl+B)', s.bold, () => chain().toggleBold().run(), <Bold size={15} />)}
      {btn('Italic (Ctrl+I)', s.italic, () => chain().toggleItalic().run(), <Italic size={15} />)}
      <span className="w-px h-4 bg-border mx-1" />
      {btn('Bullet list', s.bullet, () => chain().toggleBulletList().run(), <List size={15} />)}
      {btn('Numbered list', s.ordered, () => chain().toggleOrderedList().run(), <ListOrdered size={15} />)}
      {btn('Checklist', s.task, () => chain().toggleTaskList().run(), <ListChecks size={15} />)}
      {!compact && btn('Quote', s.quote, () => chain().toggleBlockquote().run(), <Quote size={15} />)}
      <span className="flex-1" />
      {btn('Undo (Ctrl+Z)', false, () => chain().undo().run(), <Undo2 size={15} />, !s.canUndo)}
      {!compact && btn('Redo (Ctrl+Shift+Z)', false, () => chain().redo().run(), <Redo2 size={15} />, !s.canRedo)}
    </div>
  );
}

/** A saved note, rendered read-only. */
export function NoteBody({ markdown }: { markdown: string }) {
  const editor = useEditor({
    extensions: extensions(),
    content: markdown,
    contentType: 'markdown',
    editable: false,
    editorProps: { attributes: { class: 'note-prose text-sm text-fg' } },
  });
  useEffect(() => {
    if (editor && editor.getMarkdown() !== markdown) editor.commands.setContent(markdown, { contentType: 'markdown' });
  }, [editor, markdown]);
  return <EditorContent editor={editor} />;
}
