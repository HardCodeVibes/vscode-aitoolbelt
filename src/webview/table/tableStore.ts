// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { TableEdit } from '../../tables/csv/edit';
import {
  isTableMessage,
  MAX_EDIT_CELLS,
  type ReadyTableView,
  type ShownRow,
  type TableFromWebview,
  type TableToWebview,
  type TableViewState,
} from '../../tables/protocol';
import type { VsCodeApi } from '../vscodeApi';
import { limitWidth, widthsAfter } from './columns';
import {
  columnMove,
  findProblem,
  rowMove,
  type ColumnCommand,
  type Command,
  type Move,
  type RowCommand,
} from './commands';
import { ListChoices, type ListChoice } from './listChoices';
import type { LoadedRow, LoadedRows } from './localEdit';
import { keepFor, type StepAnswer } from './newTable';
import { RowRequests } from './rowRequests';
import { blockOf, fitSelection, moveSelection, type Selection, type Size } from './selection';
import { messageOf, openText, withSteps, type CopyMessage, type Step } from './steps';
import {
  FILE_CHANGED,
  NOT_APPLIED,
  ONE_ROW_IN_SEARCH,
  rowNumberAt,
  sizeOf,
  START,
  TOO_MANY_CELLS,
  type EditorState,
  type TableState,
} from './tableState';

/** Do not search in a large table after every key. */
const SEARCH_DELAY_MS = 200;
/** A textarea has only this line end. */
function withoutReturns(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/**
 * The state of the view and all messages. React only draws it.
 *
 * `table` and `sentRows` are what the extension sent. The state has the open steps on top of them.
 */
export class TableStore {
  private state = START;
  private readonly listeners = new Set<() => void>();
  /** The last table, also while another view is shown. */
  private table: ReadyTableView | undefined;
  private sentRows: LoadedRows = new Map();
  private readonly requests = new RowRequests();
  private lastId = 0;
  private shownReveal = START.reveal;
  private place = { top: 0, left: 0 };
  private searchTimer: number | undefined;
  private readonly choices = new ListChoices();
  /** The list of a search that came while the user typed. It is shown when the editor closes. */
  private nextTable: ReadyTableView | undefined;
  /** The user chose or edited a cell since the open list was sent. */
  private hasMoved = false;
  /** The file changed, and the active row did not come yet. */
  private isActiveOld = false;
  /** The version for which the whole text of the waiting editor was asked. */
  private askedText: string | undefined;

  constructor(private readonly api: VsCodeApi<TableFromWebview, unknown>) {}

  readonly getState = (): TableState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Starts to listen, and asks for the table. */
  connect(): () => void {
    const onMessage = (event: MessageEvent<unknown>): void => {
      this.receive(event.data);
    };
    window.addEventListener('message', onMessage);
    this.api.postMessage({ type: 'ready' });
    return () => {
      window.removeEventListener('message', onMessage);
      this.cancelSearch();
    };
  }

  send(type: 'retry' | 'cancel' | 'pickDelimiter'): void {
    this.api.postMessage({ type });
  }

  setWrite(write: boolean): void {
    if (write) {
      this.set({ isPaused: false });
      this.api.postMessage({ type: 'setWrite', id: ++this.lastId, write });
    } else {
      this.choose({ write });
    }
  }

  setHeader(header: boolean): void {
    this.choose({ header });
  }

  setSheet(sheet: number): void {
    if (sheet !== this.table?.sheet || this.choices.isSheetOpen) {
      this.choose({ sheet });
    }
  }

  /** Where the user scrolled to. It stays while the table loads again. */
  get scroll(): Readonly<{ top: number; left: number }> {
    return this.place;
  }

  setScroll(top: number, left: number): void {
    this.place = { top, left };
  }

  /** True once after each change of `reveal`. */
  takeReveal(): boolean {
    const isNew = this.shownReveal !== this.state.reveal;
    this.shownReveal = this.state.reveal;
    return isNew;
  }

  // ---------- selection ----------

  select(place: number, column: number, extend: boolean): void {
    const cell = { place, column };
    this.setSelection({
      active: cell,
      anchor: extend ? this.state.selection.anchor : cell,
    });
  }

  selectRow(place: number, extend: boolean): void {
    const { anchor } = this.state.selection;
    this.setSelection({
      active: { place, column: 0 },
      anchor: {
        place: extend ? anchor.place : place,
        column: Math.max(0, this.size().columns - 1),
      },
    });
  }

  selectColumn(column: number, extend: boolean): void {
    const { anchor } = this.state.selection;
    this.setSelection({
      active: { place: 0, column },
      anchor: {
        place: Math.max(0, this.size().rows - 1),
        column: extend ? anchor.column : column,
      },
    });
  }

  move(by: Size, extend: boolean): void {
    this.setSelection(moveSelection(this.state.selection, by, this.size(), extend), true);
  }

  /** Escape: the user saw the note and goes on with this cell. */
  resume(): void {
    this.isActiveOld = false;
    this.set({ isPaused: false });
  }

  private size(): Size {
    const { view } = this.state;
    return view.kind === 'ready' ? sizeOf(view) : { rows: 0, columns: 0 };
  }

  /** The user chose this cell. */
  private setSelection(selection: Selection, isRevealed = false): void {
    this.hasMoved = true;
    this.isActiveOld = false;
    this.set({
      selection,
      isPaused: false,
      reveal: this.state.reveal + (isRevealed ? 1 : 0),
    });
    this.cancelWaitingEditor(); // its text belongs to the cell before
  }

  setWidth(column: number, width: number): void {
    this.set({
      widths: new Map(this.state.widths).set(column, limitWidth(width)),
    });
  }

  // ---------- search and other choices for the list ----------

  setSearch(text: string): void {
    this.cancelSearch();
    this.set({ search: text });
    this.searchTimer = window.setTimeout(() => {
      this.searchTimer = undefined;
      this.choose({ search: text });
    }, SEARCH_DELAY_MS);
  }

  private cancelSearch(): void {
    window.clearTimeout(this.searchTimer);
    this.searchTimer = undefined;
  }

  private choose(choice: ListChoice): void {
    this.choices.add(choice);
    this.sendNext();
  }

  private sendList(): void {
    const messages = this.choices.take(() => ++this.lastId);
    if (messages.length > 0) {
      this.hasMoved = false;
    }
    for (const message of messages) {
      this.api.postMessage(message);
    }
  }

  // ---------- cell editor ----------

  /** F2, Enter or a double click. */
  editActive(): void {
    const { place, column } = this.state.selection.active;
    const target = this.activeTarget();
    if (!target) {
      return;
    }
    const cell = target.item?.row.cells[column];
    this.openEditor({
      row: target.row,
      place,
      column,
      text: cell?.text ?? '',
      isWaiting: true,
    });
    this.fillEditor();
  }

  /** F2 is a clear action: it also ends a pause. */
  editByKey(): void {
    this.resume();
    this.editActive();
  }

  /** The user types into the empty field. False: the text must go away. */
  startTyping(): boolean {
    const { place, column } = this.state.selection.active;
    const target = this.activeTarget();
    if (!target) {
      return false;
    }
    const { item, row } = target;
    const cell = item?.row.cells[column];
    const isKnown = item?.hasText === true && cell?.isCut !== true;
    const text = isKnown ? withoutReturns(cell?.text ?? '') : undefined;
    this.openEditor({
      row,
      place,
      column,
      text: '',
      isTyped: true,
      original: text,
    });
    return true;
  }

  editName(column: number): void {
    const { view } = this.state;
    if (view.kind !== 'ready' || !view.write || !view.header) {
      return;
    }
    this.resume();
    const text = view.header[column]?.text ?? '';
    this.openEditor({
      row: 0,
      place: undefined,
      column,
      text,
      isWaiting: true,
    });
    this.fillEditor();
  }

  /** Saves the value. An old editor that goes away changes nothing. */
  closeEditor(id: number, value: string | undefined, by?: Size): void {
    const { editor } = this.state;
    if (editor?.id !== id) {
      return;
    }
    this.endEditor(() => {
      const { row, column, original, place, isWaiting } = editor;
      if (value !== undefined && value !== original && !isWaiting) {
        this.addEdit({ kind: 'setCells', row, column, values: [[value]] });
      }
      if (by && place !== undefined) {
        this.move(by, false);
      }
    });
  }

  private cancelWaitingEditor(): void {
    if (this.state.editor?.isWaiting) {
      this.endEditor();
    }
  }

  /**
   * The only way to close an editor, except for a new table (see showNextTable). What waited for the
   * end of the typing goes on: first the list that came, then the messages.
   */
  private endEditor(finish?: () => void): void {
    this.set({ editor: undefined });
    finish?.();
    this.hasMoved = true;
    this.showNextTable(true);
  }

  private showNextTable(isSameContent: boolean): void {
    const next = this.nextTable;
    this.nextTable = undefined;
    if (next) {
      this.showTable(next, isSameContent);
    }
    this.sendNext();
  }

  /** An input that has no place to go. The rest of the typing must not go anywhere either. */
  refuse(): void {
    const { note, reveal } = this.state;
    this.set({ note: note ?? NOT_APPLIED, isPaused: true, reveal: reveal + 1 });
    this.cancelWaitingEditor();
  }

  private openEditor(
    editor: Pick<EditorState, 'row' | 'place' | 'column' | 'text'> & Partial<EditorState>,
  ): void {
    this.askedText = undefined;
    this.hasMoved = true;
    this.set({
      editor: {
        id: ++this.lastId,
        isTyped: false,
        isWaiting: false,
        original: undefined,
        ...editor,
      },
      // Only rows in view are loaded.
      reveal: this.state.reveal + (editor.place === undefined ? 0 : 1),
    });
  }

  /** Gives the waiting editor its text, or asks for it. */
  private fillEditor(): void {
    const { editor, view, rows, steps } = this.state;
    if (!editor?.isWaiting || view.kind !== 'ready') {
      return;
    }
    const { place, column, row } = editor;
    const item = place === undefined ? undefined : rows.get(place);
    if (place !== undefined && (!item?.hasText || item.row.row !== row)) {
      return; // the row is on its way
    }
    const cell = place === undefined ? view.header?.[column] : item?.row.cells[column];
    const open = openText(steps, row, column);
    if (open !== undefined || !cell?.isCut) {
      this.setEditorText(open ?? cell?.text ?? '');
    } else if (steps.length === 0 && !this.choices.isOpen) {
      const { version } = view;
      const asked = `${version} ${row} ${column}`;
      if (this.askedText !== asked) {
        this.askedText = asked;
        this.api.postMessage({ type: 'cell', version, row, column });
      }
    }
  }

  private setEditorText(text: string): void {
    const { editor } = this.state;
    if (editor) {
      const original = withoutReturns(text);
      this.set({
        editor: { ...editor, text: original, original, isWaiting: false },
      });
    }
  }

  // ---------- changes ----------

  private writable(): ReadyTableView | undefined {
    const { view } = this.state;
    return view.kind === 'ready' && view.write ? view : undefined;
  }

  /**
   * The active cell, when the user can change it now. Else the input is refused: the cell on the
   * screen can be another one than the user saw.
   */
  private activeTarget(): { row: number; item: LoadedRow | undefined } | undefined {
    const view = this.writable();
    const { rows, selection, isPaused } = this.state;
    const { place } = selection.active;
    if (!view || place >= view.shownRows) {
      return undefined;
    }
    const item = rows.get(place);
    const row = rowNumberAt(view, rows, place);
    if (isPaused || this.isActiveOld || row === undefined || item?.isCurrent === false) {
      this.refuse();
      return undefined;
    }
    return { row, item };
  }

  /** Where a change of the selected block starts. Undefined: not possible now. */
  private blockTarget(): { view: ReadyTableView; row: number } | undefined {
    const view = this.writable();
    const { rows, selection, isPaused } = this.state;
    const { from, to } = blockOf(selection);
    if (!view) {
      return undefined;
    }
    const isOld = [...rows].some(([place, item]) => place >= from && place < to && !item.isCurrent);
    if (isPaused || this.isActiveOld || isOld) {
      this.refuse();
      return undefined;
    }
    if (view.search !== '' && to - from > 1) {
      this.set({ note: ONE_ROW_IN_SEARCH });
      return undefined;
    }
    const row = rowNumberAt(view, rows, from);
    if (row === undefined) {
      this.refuse();
      return undefined;
    }
    return { view, row };
  }

  /** Empties the selected cells with one edit. */
  clearCells(): void {
    if (this.size().rows === 0) {
      return;
    }
    const target = this.blockTarget();
    if (!target) {
      return;
    }
    const { from, to, column, columns } = blockOf(this.state.selection);
    if ((to - from) * columns > MAX_EDIT_CELLS) {
      this.set({ note: TOO_MANY_CELLS });
      return;
    }
    const cells = new Array<string>(columns).fill('');
    const values = new Array<string[]>(to - from).fill(cells);
    this.addEdit({ kind: 'setCells', row: target.row, column, values });
  }

  /** The extension reads the clipboard. */
  paste(): void {
    const target = this.size().columns > 0 ? this.blockTarget() : undefined;
    if (target) {
      const { column } = blockOf(this.state.selection);
      this.addStep({
        kind: 'paste',
        id: ++this.lastId,
        row: target.row,
        column,
      });
    }
  }

  /** The extension writes the clipboard. */
  copy(): void {
    const { view, steps, selection } = this.state;
    const { rows, columns } = this.size();
    if (rows === 0 || columns === 0) {
      return;
    }
    if (view.kind === 'ready' && view.search !== '' && steps.length > 0) {
      // An open edit can change which rows are found.
      this.set({ note: NOT_APPLIED });
      return;
    }
    const message: CopyMessage = { type: 'copy', ...blockOf(selection) };
    this.addStep({ kind: 'copy', id: ++this.lastId, message });
  }

  /** A command of a menu. */
  run(command: Command): void {
    if (findProblem(this.state, command) !== undefined) {
      return;
    }
    if (command === 'copy') {
      this.copy(); // changes nothing, so a pause stays
      return;
    }
    this.set({ isPaused: false });
    switch (command) {
      case 'paste':
        this.paste();
        break;
      case 'rename':
        this.editName(this.state.selection.active.column);
        break;
      case 'insertColumnLeft':
      case 'insertColumnRight':
      case 'deleteColumns':
        this.changeColumns(command);
        break;
      default:
        this.changeRows(command);
    }
  }

  private changeColumns(command: ColumnCommand): void {
    const view = this.writable();
    if (view) {
      this.addMove(columnMove(view, this.state.selection, command));
    }
  }

  private changeRows(command: RowCommand): void {
    const target = this.blockTarget();
    if (target) {
      this.addMove(rowMove(target.view, this.state.selection, target.row, command));
    }
  }

  /** An edit that moves rows or columns. The selection goes with it at once, not with the answer. */
  private addMove({ edit, selection }: Move): void {
    this.set({ widths: widthsAfter(this.state.widths, edit) });
    this.addEdit(edit);
    this.setSelection(fitSelection(selection, this.size()), true);
  }

  private addEdit(edit: TableEdit): void {
    this.set({ note: undefined });
    this.addStep({ kind: 'edit', id: ++this.lastId, edit });
  }

  private addStep(step: Step): void {
    if (this.state.view.kind === 'ready') {
      this.setSteps([...this.state.steps, step]);
      this.sendNext();
    }
  }

  /** One thing after the other: only then the row numbers of each message are right. */
  private sendNext(): void {
    const { steps, editor } = this.state;
    const [step] = steps;
    if (!this.table || this.nextTable || step?.isSent) {
      return;
    }
    if (!step) {
      if (!editor) {
        this.sendList();
      }
      return;
    }
    if (this.choices.isOpen) {
      return;
    }
    const { version } = this.table;
    const message = messageOf(step, version);
    if (!isTableMessage(message)) {
      // The extension ignores such a message. Tell the user instead.
      this.setSteps([]);
      this.set({ note: TOO_MANY_CELLS });
      return;
    }
    this.api.postMessage(message);
    if (step.kind === 'copy') {
      this.setSteps(steps.slice(1));
      this.sendNext();
    } else {
      this.setSteps([{ ...step, isSent: true }, ...steps.slice(1)]);
    }
  }

  /** Shows the open steps on top of the table of the extension. */
  private setSteps(steps: readonly Step[], change: Partial<TableState> = {}): void {
    if (!this.table) {
      return;
    }
    this.set({ ...change, steps, ...withSteps(this.table, this.sentRows, steps) });
  }

  // ---------- rows ----------

  /** The view draws these places now. `to` is not one of them. */
  showPlaces(from: number, to: number): void {
    this.requests.draw({ from, to });
    this.askForRows();
  }

  private askForRows(): void {
    const { table: view } = this;
    if (!view || this.state.view.kind !== 'ready' || this.nextTable) {
      return;
    }
    for (const { from, to } of this.requests.take(view, this.sentRows)) {
      this.api.postMessage({ type: 'rows', version: view.version, from, to });
    }
  }

  private onRows(from: number, answer: readonly ShownRow[]): void {
    if (answer.length === 0) {
      return; // the request stays open: asking again would never end
    }
    this.requests.close(from);
    const rows = new Map<number, LoadedRow>(this.sentRows);
    for (const [index, row] of answer.entries()) {
      rows.set(from + index, {
        row,
        isCurrent: true,
        hasText: true,
        isLoaded: true,
      });
    }
    this.requests.trim(rows);
    this.sentRows = rows;
    this.setSteps(this.state.steps);
    if (this.state.rows.get(this.state.selection.active.place)?.isCurrent) {
      this.isActiveOld = false;
    }
    this.fillEditor();
    this.askForRows();
  }

  // ---------- messages ----------

  private receive(data: unknown): void {
    // Other messages (for example from VS Code itself) are ignored.
    const message = data as TableToWebview | null | undefined;
    const version = this.state.view.kind === 'ready' ? this.table?.version : undefined;
    switch (message?.type) {
      case 'view':
        if (message.view.kind === 'ready') {
          this.onTable(message.view);
        } else {
          this.onOtherView(message.view);
        }
        break;
      case 'rows':
        if (message.version === version) {
          this.onRows(message.from, message.rows);
        }
        break;
      case 'cell': {
        const { editor } = this.state;
        const isWanted = editor?.row === message.row && editor.column === message.column;
        if (message.version === version && isWanted && editor.isWaiting) {
          this.setEditorText(message.text);
        }
      }
    }
  }

  private onOtherView(view: TableViewState): void {
    const { editor, steps } = this.state;
    this.cancelSearch();
    this.choices.clear();
    this.nextTable = undefined;
    this.requests.clear();
    this.sentRows = new Map();
    const hasLost = steps.length > 0 || (editor !== undefined && !editor.isWaiting);
    this.set({
      view,
      rows: this.sentRows,
      editor: undefined,
      steps: [],
      note: hasLost ? FILE_CHANGED : undefined,
      isPaused: hasLost,
    });
  }

  private onTable(view: ReadyTableView): void {
    const isOpen = this.state.view.kind === 'ready';
    const isSameContent =
      isOpen &&
      (view.sameContent === true ||
        view.version === this.table?.version ||
        view.version === this.nextTable?.version);
    const isNewList = isOpen && view.version !== this.table?.version;
    const { editor } = this.state;
    const isTyping = editor !== undefined && !editor.isWaiting;
    this.choices.close(view, this.table?.version);
    this.nextTable = view;
    if (!isSameContent || !isNewList || !isTyping || !view.write || this.answerOf(view)) {
      this.showNextTable(isSameContent);
    } // else the list must not change below the editor
  }

  private answerOf(view: ReadyTableView): StepAnswer | undefined {
    const [step] = this.state.steps;
    return step?.isSent && step.id === view.editAnswer?.id
      ? { step, done: view.editAnswer.done }
      : undefined;
  }

  private showTable(view: ReadyTableView, isSameContent: boolean): void {
    const { sentRows, selection, reveal, isActiveOld, steps, ...kept } = keepFor({
      view,
      before: this.table,
      sentRows: this.sentRows,
      state: this.state,
      answer: this.answerOf(view),
      isSameContent,
      hasMoved: this.hasMoved,
      isDrawn: (place) => this.requests.isDrawn(place),
    });
    this.isActiveOld ||= isActiveOld;
    this.sentRows = sentRows;
    this.table = view;
    this.requests.clear();
    this.setSteps(steps, { ...kept, search: this.searchFor(view) });
    // The size is the one with the open steps.
    this.set({ selection: fitSelection(selection, this.size()), reveal });
    this.fillEditor();
    this.askForRows();
  }

  /** An older answer must not change the field while the user types. */
  private searchFor(view: ReadyTableView): string {
    const isNewer = this.searchTimer !== undefined || this.choices.hasSearch;
    return isNewer ? this.state.search : view.search;
  }

  private set(change: Partial<TableState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) {
      listener();
    }
  }
}
