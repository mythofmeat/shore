Feature: The system prompt
  The system prompt is what a character's model is told before the messages of a
  thread: who the character is, what it has noted down, and what else is going
  on. The config lists its parts. A thread in use mostly keeps the prompt it
  started with, so that the provider can go on reusing what it has cached.

  Background:
    Given the character "ada"

  Rule: The prompt is made of the parts the config lists, in that order

    Scenario: The three kinds of parts
      Given the config lists these parts:
        | part                       |
        | the config file "house.md" |
        | the workspace file SOUL.md |
        | Shore's "reminders"        |
        | Shore's "project"          |
      When the user sends the first message in a thread
      Then the system prompt is the text of "house.md", that of SOUL.md, ada's reminders and the thread's project

    Scenario Outline: The parts Shore writes
      Given the config lists Shore's part "<part>"
      When the user sends the first message in a thread
      Then the prompt has <what>

      Examples:
        | part              | what                                                                |
        | current_thread    | the thread's name and the project it is in                          |
        | pinned_threads    | the pinned threads, if there are any                                |
        | recent_threads    | the newest threads that are in no project, if there are any         |
        | project_list      | the projects, if there are any                                      |
        | reminders         | the reminders that come first, if there are any                     |
        | project           | the instructions and files of the thread's project, if it is in one |
        | shell             | how to use the chat logs and "shore self", if ada has bash          |
        | text_before_tools | where to put what the user is to read, as told below                |

    Scenario: A part that isn't listed
      Given the config lists no "shell"
      When the user sends a message
      Then nothing of that part is sent, on any provider

    Scenario: A config from before the parts were separate
      Given the config lists Shore's part "overview"
      When the user sends a message
      Then it stands for every part Shore writes but the project

    Scenario Outline: Names are only filled in where the user wrote the file
      Given the text "You are {{char}}, and you talk with {{user}}." is in <a file>
      And the user is called Mara
      When the user sends a message
      Then the prompt says "<text>"

      Examples:
        | a file                       | text                                          |
        | a config file that is listed | You are ada, and you talk with Mara.          |
        | a listed workspace file      | You are {{char}}, and you talk with {{user}}. |

    Scenario: A part for some models only
      Given the config lists the file "short.md" for models whose name matches "haiku"
      When a message is answered by another model
      Then the prompt has nothing of "short.md"

    Scenario: A listed workspace file is missing or blank
      Given the config lists the workspace file MEMORY.md, which ada does not have
      When the user sends a message
      Then the message is answered, and the prompt has no part for MEMORY.md

    Scenario Outline: Without a usable prompt nothing is sent
      Given <the config is wrong>
      When the user sends a message
      Then Shore asks no model, and says <what is wrong>

      Examples:
        | the config is wrong                | what is wrong                         |
        | the config lists no parts          | that there is no list of prompt parts |
        | a listed config file can't be read | which file, and why                   |

    Scenario: A model that shows only what comes after its last tool call
      Given the config lists Shore's part "text_before_tools"
      And ada has tools, and a model that may shorten what it writes before a tool call
      When the user sends a message
      Then the prompt tells ada to put what the user is to read after the last tool call

  Rule: The lists tell the character what else it has going on

    Scenario: What the lists have
      Given ada has pinned threads, projects, other threads and reminders
      When the user sends the first message in a new thread "Garden"
      Then the prompt says that ada is in "Garden", and when the lists were written
      And it lists the pinned threads, the recent threads, the projects and the reminders

    Scenario Outline: What the lists leave out
      Given ada has <something>
      When the user sends the first message in a new thread
      Then no list mentions it

      Examples:
        | something                                   |
        | an archived thread                          |
        | an archived project                         |
        | a thread in which a wake had nothing to say |

    Scenario: There is more than fits
      Given ada has 20 recent threads and 15 reminders
      When the user sends the first message in a new thread
      Then the lists have the 15 newest threads and the 12 reminders that come first
      And it says how many more there are of each

    Scenario: A reminder that has trouble
      Given the check of one of ada's reminders has failed
      When the user sends the first message in a new thread
      Then the list says under that reminder when the check failed and why

    Scenario: The character has no bash
      Given ada does not have bash
      When the user sends the first message in a new thread
      Then the prompt has no "shell"

  Rule: A thread in use keeps the prompt it started with, except for config files on models other than Claude's

    Scenario: A workspace file changes between two messages
      Given ada's prompt has the workspace file MEMORY.md
      And the user sent a message in "Garden" a minute ago
      When MEMORY.md is changed and the user sends another message in "Garden"
      Then the message is sent with the text that MEMORY.md had before
      And a thread started now gets the text it has now

    Scenario Outline: A config file changes between two messages
      Given "Garden" is answered by <a model>, and its last message was a minute ago
      When the config file "house.md" is changed and the user sends another message
      Then the message is sent with <the text>

      Examples:
        | a model         | the text                     |
        | a Claude model  | the text the file had before |
        | any other model | the text the file has now    |

    Scenario: The thread moves to another Claude model
      Given "Garden" is answered by a Claude model
      When the user gives it another Claude model of the same provider
      Then its next message is sent with the prompt that the thread started with

  Rule: The character hears of changes after a pause

    Scenario: A thread on a model that isn't a Claude model
      Given MEMORY.md was changed since "Garden" was started
      And "Garden" has been quiet for longer than the model's provider keeps its cache, an hour by default
      When the user sends a message in "Garden"
      Then the message is sent with a prompt written anew, and pinned commands have been run again

    Scenario: A thread on a Claude model
      Given MEMORY.md was changed since "Garden" was started
      And "Garden" has been quiet for longer than the model's provider keeps its cache, an hour by default
      When the user sends a message in "Garden"
      Then the message is sent with the prompt that the thread started with
      And before the user's words it has a note of the lines removed from MEMORY.md and those added

    Scenario: Only the lists are different
      Given "Garden" is answered by a Claude model
      And the user started another thread since "Garden" was started
      And "Garden" has been quiet for longer than the model's provider keeps its cache, an hour by default
      When the user sends a message in "Garden"
      Then the message has no note of the other thread, and the lists stay as they were

    Scenario: The same change is not told twice
      Given ada was told in "Garden" that MEMORY.md changed
      When the user sends a message in "Garden" after another long pause
      Then the message has no note of that change

    Scenario: The message that told of the change is deleted
      Given ada was told in "Garden" that MEMORY.md changed
      When the user deletes that message and the reply to it, and sends another one
      Then the new message has the note of the change

    Scenario: Keepalive has held the cache for the thread
      Given MEMORY.md was changed since "Garden" was started
      And Shore has kept the provider's cache for "Garden" warm through a long pause
      When the user sends a message in "Garden"
      Then the message is sent with the text that MEMORY.md had before, and no note

  Rule: The user can have the prompt written anew at once

    Scenario Outline: The prompt is refreshed
      Given a file in ada's prompt was changed since "Garden" was started
      When <the user acts>
      Then the next message in "Garden" is sent with the text the file has now, on any model

      Examples:
        | the user acts                                        |
        | the user runs "shore thread prompt garden --refresh" |
        | the user compacts "Garden"                           |

    Scenario Outline: A file is refreshed together with the config
      Given <a file> in ada's prompt was changed since "Garden" was started
      When the user runs "shore --thread garden config reload --yes"
      Then the next message in "Garden" is sent with the text the file has now, on any model

      Examples:
        | a file                      |
        | a workspace file            |
        | a file of the config folder |

    Scenario: The character has already been told of the change
      Given ada was told in "Garden" that MEMORY.md changed
      When the user runs "shore --thread garden config reload --yes"
      Then the next message in "Garden" is sent with the text that MEMORY.md has now in the prompt

    Scenario: The user looks at the prompt
      Given "Garden" is answered by a Claude model
      And a file in ada's prompt was changed since "Garden" was started
      When the user runs "shore thread prompt garden"
      Then the command shows each part as the next message sends it
      And it shows every part of the system prompt, Shore's own included
      And it marks the part whose file has changed
      And no pinned command is run and nothing is refreshed
