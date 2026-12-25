Feature: Sending messages
  A message is what the user writes to a character in a thread: words, attached
  files or both. Shore keeps the message in the thread, and then the
  character's model writes a reply to it. A message Shore refuses isn't kept.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: A message is kept before its reply begins

    Scenario: The user sends a message
      When the user sends "Hello" in the thread "Garden"
      Then "Hello" is kept as the last message in the thread
      And everyone who has the thread open sees it
      And ada starts to write a reply

    Scenario: The message stays when no reply comes
      Given the model can't be reached
      When the user sends "Hello" in the thread "Garden"
      Then the user is told why there is no reply
      And "Hello" is still the last message in the thread

    Scenario Outline: Where the command line takes the message from
      When the user runs "<command>"
      Then ada is sent <message>

      Examples:
        | command                            | message                                   |
        | shore msg send what about the roof | "what about the roof"                     |
        | git diff \| shore msg send         | what "git diff" printed                   |
        | shore msg send                     | what the user then writes in their editor |

    Scenario: Nothing typed and nothing attached
      When the user sends a message with no words and no attachment
      Then nothing is sent

  Rule: A new message takes the place of the reply being written in its thread

    Scenario: The user sends a message from the command line in the middle of a reply
      Given ada is writing a reply in "Garden"
      When the user sends "Never mind" there with "shore msg send"
      Then the reply being written ends at once, for everyone watching it
      And ada starts to write a reply to "Never mind" without waiting

    Scenario: A reply in another thread goes on
      Given ada is writing a reply in "Roof"
      When the user sends a message in the thread "Garden"
      Then ada writes both replies at the same time

  Rule: A message that can't be answered is refused and not kept

    Scenario Outline: What stops a message from being sent
      Given <state>
      When the user sends a message in the thread "Garden"
      Then Shore refuses because <reason>
      And no message is added to the thread

      Examples:
        | state                   | reason                                       |
        | Shore is stopped        | no model is called until the user resumes it |
        | no chat model is set up | there is no model to answer                  |

    Scenario: A message holds at most 1 MiB of text
      When the user sends a message with more than 1 MiB of text
      Then Shore refuses because the text is too long
      And no message is added to the thread

  Rule: A message tells the model the time when enough of it has passed

    Scenario Outline: Whether a message comes with the time
      Given the last entry in "Garden" is <entry> old
      And the model was last told the time <told> before now
      When the user sends a message in the thread "Garden"
      Then the model is sent the message <with>

      Examples:
        | entry      | told       | with                                                     |
        | 10 minutes | 50 minutes | without the time                                         |
        | 10 minutes | 1 hour     | with the date and time                                   |
        | 30 minutes | 50 minutes | with the date and time, and roughly how much later it is |

    Scenario: A new thread doesn't open with the time
      When the user sends the first message in a new thread
      Then the model is sent the message without the time

    Scenario: Part of the conversation is no longer sent to the model
      Given all but the newest messages in "Garden" have been archived
      When the user sends a message in the thread "Garden"
      Then the first of the user's messages that the model is sent has its date and time

    Scenario: The user has been writing in another thread
      Given the last entry in "Garden" is 3 hours old
      And the user wrote in ada's thread "Roof" 20 minutes ago
      When the user sends a message in the thread "Garden"
      Then the model is also told that the user was last in "Roof", and how long ago

    Scenario Outline: The user chooses how often messages tell the time
      Given chat.user_timestamps is "<setting>"
      When the user sends "Hello" in the thread "Garden"
      Then the model is sent "Hello" <with>

      Examples:
        | setting | with                                              |
        | always  | with the date and time, however little has passed |
        | never   | without the time, however long it has been        |

  Rule: The user can add an instruction that gets no reply

    Scenario: The user adds an instruction
      When the user adds "Answer in French" with "shore msg send --system"
      Then the instruction is kept as the last entry in the thread
      And ada doesn't write a reply
      And the model is sent the instruction with the user's next message

    Scenario: The user adds an instruction in the middle of a reply
      Given ada is writing a reply in "Garden"
      When the user adds an instruction to the thread
      Then ada finishes the reply
      And the instruction is kept after it

  Rule: A damaged entry doesn't cost the rest of its thread

    Scenario: Part of a thread can't be read
      Given one entry of "Garden" is damaged on the daemon's disk
      When the daemon loads the thread
      Then every other entry is there
      And the damaged one is set aside, and the daemon's log says where
