import { createContext, use, type ReactNode } from 'react';
import type { ActionResult, LibraryState } from '../shared/types.ts';
import type { MenuRequest } from './Menu.tsx';
import type { ViewId } from './view.ts';

export interface AppContextValue {
  state: LibraryState;
  go(view: ViewId): void;
  /** Shows the message if the action fails. Answers whether it worked. */
  run(action: Promise<ActionResult>): Promise<boolean>;
  problem: string;
  dismissProblem(): void;
  /** A short note that something worked, which goes away by itself. With undo, it has an Undo button and stays longer. */
  say(message: string, undo?: () => void): void;
  showMenu(menu: MenuRequest): void;
  showDialog(dialog: ReactNode): void;
  closeDialog(): void;
}

export const AppContext = createContext<AppContextValue | null>(null);
export const useApp = () => use(AppContext)!;
