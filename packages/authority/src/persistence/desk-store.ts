import * as Schema from "effect/Schema";
import {
  QuestionSchema,
  ArrangementSchema,
  RememberedChatSchema,
  WindowSettingsSchema,
  type Question,
  type RememberedChat,
  type SavedArrangement,
  type WindowSettings,
} from "../desk/desk-schemas.ts";
import type { StateDatabase } from "./state-database.ts";

const SETTINGS_KEY = "settings";
const LAST_FOLDER_KEY = "last-folder";
const CHATS_KEY = "chats";
const ARRANGEMENT_WITHOUT_FOLDER_KEY = "arrangement";

function arrangementKey(folderId: string | null): string {
  return folderId === null
    ? ARRANGEMENT_WITHOUT_FOLDER_KEY
    : `${ARRANGEMENT_WITHOUT_FOLDER_KEY}:${folderId}`;
}

function parseStored<S extends Schema.Decoder<unknown, never>>(
  schema: S,
  json: string | undefined,
): S["Type"] | undefined {
  if (json === undefined) {
    return undefined;
  }
  try {
    return Schema.decodeUnknownSync(schema)(JSON.parse(json));
  } catch {
    return undefined;
  }
}

export class DeskStore {
  private readonly database: StateDatabase;

  constructor(database: StateDatabase) {
    this.database = database;
  }

  loadArrangement(folderId: string | null): SavedArrangement | undefined {
    return parseStored(ArrangementSchema, this.readValue(arrangementKey(folderId)));
  }

  listArrangements(): readonly SavedArrangement[] {
    return this.database.tryRead(() => {
      const rows = this.database.sqlite
        .prepare("SELECT value FROM window_state WHERE key = :key OR key LIKE :key || ':%'")
        .all({ key: ARRANGEMENT_WITHOUT_FOLDER_KEY }) as unknown as readonly {
        readonly value: string;
      }[];
      return rows
        .map((row) => parseStored(ArrangementSchema, row.value))
        .filter((arrangement) => arrangement !== undefined);
    }, []);
  }

  saveArrangement(arrangement: SavedArrangement): boolean {
    return this.writeValue(arrangementKey(arrangement.folderId), JSON.stringify(arrangement));
  }

  loadSettings(): WindowSettings | undefined {
    return parseStored(WindowSettingsSchema, this.readValue(SETTINGS_KEY));
  }

  saveSettings(settings: WindowSettings): boolean {
    return this.writeValue(SETTINGS_KEY, JSON.stringify(settings));
  }

  loadLastFolderId(): string | undefined {
    return this.readValue(LAST_FOLDER_KEY);
  }

  saveLastFolderId(folderId: string): boolean {
    return this.writeValue(LAST_FOLDER_KEY, folderId);
  }

  loadChats(): readonly RememberedChat[] {
    return parseStored(Schema.Array(RememberedChatSchema), this.readValue(CHATS_KEY)) ?? [];
  }

  saveChats(chats: readonly RememberedChat[]): boolean {
    return this.writeValue(CHATS_KEY, JSON.stringify(chats));
  }

  listQuestions(): readonly Question[] {
    return this.database.tryRead(() => {
      const rows = this.database.sqlite
        .prepare("SELECT body FROM questions ORDER BY asked_at_ms ASC")
        .all() as unknown as readonly { readonly body: string }[];
      return rows
        .map((row) => parseStored(QuestionSchema, row.body))
        .filter((question) => question !== undefined);
    }, []);
  }

  saveQuestion(question: Question): boolean {
    return this.database.tryWrite(() => {
      this.database.sqlite
        .prepare(
          `INSERT INTO questions (question_id, asked_at_ms, body) VALUES (:questionId, :askedAtMs, :body)
           ON CONFLICT(question_id) DO UPDATE SET body = excluded.body`,
        )
        .run({
          questionId: question.questionId,
          askedAtMs: question.askedAtMs,
          body: JSON.stringify(question),
        });
    });
  }

  deleteQuestion(questionId: string): boolean {
    return this.database.tryWrite(() => {
      const result = this.database.sqlite
        .prepare("DELETE FROM questions WHERE question_id = :questionId")
        .run({ questionId });
      return Number(result.changes) > 0;
    });
  }

  private readValue(key: string): string | undefined {
    return this.database.tryRead(() => {
      const row = this.database.sqlite
        .prepare("SELECT value FROM window_state WHERE key = :key")
        .get({ key }) as { readonly value: string } | undefined;
      return row?.value;
    }, undefined);
  }

  private writeValue(key: string, value: string): boolean {
    return this.database.tryWrite(() => {
      this.database.sqlite
        .prepare(
          `INSERT INTO window_state (key, value) VALUES (:key, :value)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run({ key, value });
    });
  }
}
