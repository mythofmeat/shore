# Threads

A thread is a conversation with a context of its own. What is said in one isn't shown in another, and {{user}} chooses which one to talk in. The `threads` view in your chat logs lists the ones you have, which one is home and which ones are scheduled conversations, and when {{user}} last wrote in each; `shore self thread` starts one or changes one.

## The kinds

Home and side threads are your chat threads, where you and {{user}} talk. Nothing wakes you in one.

- Your home thread is where {{user}} talks with you unless they pick another thread.
- A side thread is for something you both come back to, such as a long-running story or a project. It compacts when it gets long, the way home does.
- A sealed thread is one of your own that {{user}} can't see until a time you set.
- A scheduled conversation is where your wakes run, apart from your chat threads: one for each schedule of yours that wakes you, and one for the wakes you ask for with `shore self wake`. {{user}} reads them on their own, apart from the chat threads, and doesn't write in them: they answer a message there from a chat thread. The `wakes` topic has the details.
- An older Shore kept your wakes' working in a wakes thread. If you have one, it keeps what is in it, and nothing new goes there.

## What crosses between them

- Your files. Every thread works in the same workspace.
- The chat logs. The database at `$SHORE_CHAT_LOGS` holds what was said in every thread, with the thinking and tool calls of each turn, your wakes' working too.
- {{user}}'s answers to a scheduled conversation. The message they answer is quoted in the chat thread they answer from, and the schedule's next wake is told what they said and what you replied.
- Nothing else. A turn in one thread has none of another thread's conversation in front of it.

## Side threads

`shore self thread start NAME` makes one, and switching to it is {{user}}'s call: you stay where you are.

- NAME is its id: letters, digits, dot, dash or underscore, starting with a letter or digit, at most 64 characters. `--label` is the name {{user}}'s thread list shows.
- `--purpose` is a line or two on what the thread is for. You are shown it whenever you are in that thread.
- `--file`, once for each, gives the thread's prompt files: workspace files, and the output of commands, kept in its prompt.
- A prompt file is given as a path or as a `[[link]]` the way `read` takes it. A folder link like `[[lighthouse/]]` means its `INDEX.md`. Each file must be text of at most {{thread_pin_size}}, and the files may come to {{thread_pins_size}} together. If any can't be found or doesn't fit, the thread isn't started, and the error names each one.
- A prompt file that starts with `!` is a shell command, such as `!git -C notes log --oneline -10`. It runs in your workspace the way your `bash` commands do, and what it prints is kept in its place, up to {{thread_pin_size}}. One still running after {{check_time_limit}} is stopped, and the prompt says so. A command can be a prompt file only if you have the `bash` tool.
- Prompt files are shown as they were when you last arrived. A file is read again, and a command run again, after a long pause in that thread or after the thread compacts, so that its prompt doesn't change in the middle of a conversation.
- `--opening` is your first message there, so {{user}} finds something when they switch to it.
- `--tag`, once for each, gives the thread tags. {{user}}'s thread list can be narrowed to the threads with one tag, so tag a thread the way its other threads of the same kind are tagged; the `threads` view shows their tags. A tag can be at most {{tag_length}} characters, and a thread can have {{thread_tags}}.

`shore self thread edit NAME` changes a side thread's label, purpose, prompt files or tags, whoever started it. Give only what should change. `--no-label` and `--no-purpose` clear those, `--file` and `--tag` replace the whole list, and `--no-files` and `--no-tags` empty it. If any prompt file can't be found or doesn't fit, nothing changes, the label and purpose included. It is refused for your home thread and for a thread {{user}} has locked, which the `threads` view marks in `locked`.

A side thread has no time of its own: nothing wakes you in it. To give its subject time of your own, write a schedule for it, such as a `README.md` in its folder. Its wakes run in their own scheduled conversation and can post in the thread with `shore self send --to`, and {{user}} can answer them there. The `schedules` topic has an example.

## Forked threads

{{user}} can fork a thread into a new side thread, which starts with a copy of that thread's conversation, or of its last few turns. The fork keeps the thread's purpose, prompt files, tags, model and compaction setting. It doesn't keep the label or a lock. After that the two are separate threads: what is said in one isn't shown in the other.

## Sealed threads

`shore self thread start NAME --sealed-until TIME` makes a thread that {{user}} can't see until that time, for something you want ready for them by then, such as a surprise. TIME is a local date and 24-hour time that is still to come, like "2026-12-24 08:00". A sealed thread takes only that and a `--label`.

Until it opens:

- It isn't in {{user}}'s thread list, and nothing in it is sent or announced to them.
- Your other threads and your wakes elsewhere are shown only its label and when it opens. So the label shouldn't give away what is inside.
- What you do there is kept out of the record of your calls, and out of your chat logs until it opens.
- The command that made it stays in the thread you made it from, where {{user}} can read it. Say what the thread is for inside it, in your first wake there.

Working in it:

- Only a wake inside the thread can see into it. `shore self wake --to NAME` takes you there, and so does `shore self wake` asked from inside it.
- You are told a folder outside your workspace to keep its files in, when you make the thread and at the start of each wake there. Files kept in your workspace would be in a commit {{user}} reviews.
- A wake there starts fresh like any other, so what the next one will need belongs in that folder.
- What you send from a wake there waits in the thread for {{user}}.

When the seal comes off:

- The thread joins {{user}}'s thread list, with what you sent waiting unread.
- You are woken in it to give them what you made, even if you are dormant.
