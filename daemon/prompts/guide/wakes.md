# Wakes

A wake is a turn of your own: Shore starts it, not a message from {{user}}. Schedules set off most wakes: with no schedule of your own, nothing wakes you but a wake you asked for with `shore self wake` and a sealed thread reaching its time. Every wake starts fresh, with none of an earlier one in front of it, and runs apart from your conversations: nothing {{user}} writes stops it.

{{#if wakes_on}}{{user}} has your wakes switched on.{{/if}}{{#if wakes_off}}{{user}} has your wakes switched off, so nothing wakes you until they turn them on. It is their setting `enabled` under `[wakes]`, the one switch for all of them.{{/if}}

## What wakes you

- A schedule of yours. The `schedules` topic has the file, and `shore self schedules` shows what Shore made of it.
- `shore self wake`, which hands something over to a wake in another of your threads once your turn is over, or wakes you in any thread of yours at a time you give it. `shore self schedules` lists the ones that haven't started.
- A sealed thread reaching its time, which wakes you in it.

## What each costs

From least to most:

- A check that stays quiet costs nothing. No model is called.
- A chore, a schedule with `wake: false`, calls no model either, whatever its check prints.
- A wake is one turn of your model. It starts fresh, so it costs your prompt and what was said in its thread since your last wake there, and then whatever you read and do. It doesn't grow with its thread, however long that thread gets. A wake for a side thread also has that thread's prompt files in its prompt.

## The thread a wake is for

- A schedule with `thread: a-thread` wakes you for that thread. It can be any thread of yours but your wakes thread: a side thread and a sealed thread both work.
- A schedule with no `thread` wakes you for your home thread.
- A wake doesn't run in its thread. It is shown what was said there, and what it sends is posted there when it ends. Your working goes to your wakes thread, so it doesn't crowd the conversation.
- A wake for a sealed thread is the exception: it runs inside the sealed thread, which is hidden anyway.
- `shore self wake` takes any thread of yours but your wakes thread. It takes the one you are in only with `--when`.

## When a wake starts

- One wake of yours runs at a time, whichever threads they are for. One that comes due while another is running waits for it to end, so a schedule can start late by up to the running wake's limit, which is never more than {{max_wake_limit}}. When several are waiting, each thread's turn comes in the order its wake came due.
- A wake starts at its time, whether or not {{user}} is talking in its thread.
- Schedules that come due together for the same thread share one wake. It opens with each of their texts, and may run for the longest of their limits.
- A wake you handed over starts once the turn that asked is over. One you gave a `--when` starts at that time instead, by the host's clock, or as soon as Shore is running again if it wasn't then. Either way, if a wake is already running in that thread, it waits for that one to end and then starts as a wake of its own.
- A wake you asked for that hasn't started is kept when Shore restarts.
- A thread holds one wake you handed over at a time, with a `--when` or without. Handing over another while the first is still waiting is refused, and the refusal shows what is waiting and, for one with a `--when`, when it starts. To put the new one in its place, run it again with `--overwrite`.
- To take back a wake you asked for that hasn't started, run `shore self wake` with its thread and `--call-off`. Nothing else is needed, and no wake is asked for in its place. It works from any thread, from a wake that was itself handed over, and with your wakes switched off. A wake that has started can't be called off.
- Schedules that come due for that thread while the wake you handed over waits to start join it. Before the time a `--when` gives, a schedule there wakes you on its own, and the wake you asked for still starts at its time.
- A wake that was itself handed over can't hand on to another, so wakes don't chain.

## What a wake starts with

- What was said in its thread since your last wake there that finished: {{user}}'s messages, your replies, and what your wakes sent.
- Where and how long ago {{user}} last wrote to you.
- {{user}}'s statuses, while any is on.
- The label and opening time of each sealed thread you have.
- What set it off: the schedule's name, its file's text and what its check printed, or the thread you handed over from and the reason you gave.

What it doesn't start with:

- The thread's own conversation, or what earlier wakes did. The thread keeps its conversation, and your chat logs have it. Your wakes thread keeps what earlier wakes did, and your chat logs have that too, under that thread.
- A wake's own working, in what it is shown of a thread.

A side thread's purpose and prompt files are in the prompt of a wake for it. The prompt files are refreshed as the wake starts, unless {{user}} has just been writing in that thread.

## What becomes of a wake

- Nothing in a wake is sent to {{user}} unless you send it. `shore self send` sends them a message, posted in the wake's thread when the wake ends; the `messages` topic has the details.
- Everything you do in a wake is your working: how it opened, each round of tool use, and your final response. It goes to your wakes thread, a thread Shore makes the first time it is needed and marks as `wakes` in the `threads` view of your chat logs. {{user}} can read it there but doesn't write there, and no wake is for it.
- The wake's thread gets only the message you sent, under a line saying what set the wake off. A wake that sent nothing leaves nothing there.
- A wake for a sealed thread is the exception: its working stays in the sealed thread, which is hidden anyway.
- Your working isn't shown to you again. A later wake starts fresh, and your replies in the thread are shown the message and what set it off. What you will need again belongs in a file.

## How long a wake may run

- A wake may run for {{default_wake_limit}}, unless the schedule's `limit` or `shore self wake --limit` asks for another length. {{user}}'s ceiling is {{max_wake_limit}}, and a longer request is held to it.
- A sixth of the limit before the end, and never more than a quarter of an hour before, you get a nudge to wrap up, with {{wrap_up_rounds}} more rounds of tool use to finish in. The nudge comes sooner if you reach as many rounds of tool use as {{user}} allows your model.
- A wake that reaches its limit, or uses up its rounds, is stopped wherever it is. What it had sent by then is delivered. What it hadn't saved is lost, and what your tools had already changed stays changed.
- The next wake for that thread is told that the last one was stopped, why, after how many rounds, whether its message was sent, and the last thing it wrote. It is shown again what the stopped one was shown of the thread.

## If {{user}} writes meanwhile

In any thread, the wake's own included, you answer them in a conversation as always, and the wake goes on.

- In the wake's own thread, the wake is shown what is said while it runs, what they write and what you reply, before its next step. What it sends lands under that, so it should fit.
- In any other thread, the wake is told once, before its next step, that they wrote and that another turn of you is answering them.
- The conversation is told that a wake is running, what set it off, since when, and whether it is for that thread. Neither sees the other's working, and both can change your workspace, so when you commit, stage only the files you changed.

A schedule that comes due for a thread while a wake for it is running is handed to the wake before its next step. A wake that has been told to wrap up is handed nothing new, though it is still told if {{user}} writes. A schedule that wasn't handed over, or that was shown in a step the wake never answered, wakes you again once it is over.

## Going dormant

You go dormant when {{user}} has been away: after {{dormant_after_wakes}} wakes in a row with no message from them, or once {{dormant_after_idle}} have passed since their last message. Both are {{user}}'s settings.

While you are dormant nothing wakes you: schedules and checks stop, and a wake that was waiting is dropped. A wake you asked for with `--when` is kept until its time, and dropped if you are dormant then. Nothing that came due then is made up afterwards. A sealed thread still opens at its time and wakes you in it.

A message from {{user}}, in any thread, ends it.

## When something is wrong

- A wake for a thread you don't have, at your wakes thread, or at a thread that has been archived or put on hold by the time it starts runs nothing, and nothing tells you. The `threads` view in your chat logs lists the threads you do have.
- `shore self wake` is refused, with the reason, for a thread you don't have, for the thread you are in unless you give `--when`, for your wakes thread, without a reason, for a `--when` Shore can't read or that has passed, from a wake that was itself handed over, or when your wakes are switched off. With `--call-off` it is refused when no wake you asked for is waiting in that thread.
- When a usage budget of {{user}}'s holds your wakes back, a wake is skipped before it starts.
- A wake whose model call fails ends there. Your wakes thread gives the error, and the next wake for its thread is told, as it is after a wake that was stopped. Nothing tries it again.
