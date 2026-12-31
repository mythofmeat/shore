Feature: Editing and deleting messages
  The user can change or remove what was said in a thread, by them and by the
  character. The model is then sent the thread as the user has left it. Copies
  of a deleted message can remain elsewhere; purging it removes those too.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: An edit replaces a message's words and leaves the rest of the thread alone

    Scenario: The user edits a message of their own
      Given ada has replied to "Where do the beens go?"
      When the user changes the message to "Where do the beans go?"
      Then the model is sent the new words with later messages
      And ada's reply stays as it was

    Scenario: The user edits a reply
      Given ada thought and called a tool before it wrote "In the south bed"
      When the user changes the reply to "In the north bed"
      Then the reply has the new words, and still has its thinking and tool call
      And the model is sent the new words with later messages

    Scenario Outline: The user edits a reply that was written around a tool call
      Given ada wrote "Let me look", called a tool, and then wrote "In the south bed"
      When the user changes the reply's words to <new words>
      Then <before> is before the tool call, and <after> after it

      Examples:
        | new words                          | before        | after              |
        | "Let me look" and "In the hothouse" | "Let me look" | "In the hothouse" |
        | "Let me see" and "In the hothouse"  | "Let me see"  | "In the hothouse" |
        | "In the hothouse"                   | nothing       | "In the hothouse" |

    Scenario: The user edits a message in their own editor
      Given VISUAL or EDITOR names the user's editor
      When the user runs "shore msg edit last" without the new words
      Then the reply opens in that editor
      And the reply gets the words that the user saves

    Scenario Outline: The user leaves the editor without new words
      Given "shore msg edit last" has opened a message in the user's editor
      When the user <leaves>
      Then the message stays as it was

      Examples:
        | leaves                             |
        | closes the editor without a change |
        | deletes all the words and saves    |

    Scenario: A message can't be edited down to nothing
      When the user runs "shore msg edit last ''"
      Then the command fails and says how to delete the message instead

  Rule: Deleting a message removes it from its thread for good

    Scenario: The user deletes a reply with tool calls
      Given ada called two tools in its last reply
      When the user deletes the reply
      Then its words, its tool calls and their results are gone from the thread
      And the model isn't sent any of it again

    Scenario: The user deletes a message of their own
      Given ada has replied to "Hello"
      When the user deletes "Hello"
      Then the reply stays

    Scenario: The user deletes several messages, and one of them isn't there
      When the user runs "shore msg delete -1 -2 m_unknown"
      Then the command fails and says which message isn't there
      And no message is deleted

  Rule: On the command line a message is named by its ID, its place or "last"

    Scenario Outline: The user names a message by its place
      Given the thread has the messages "One", "Two" and "Three"
      When the user runs "shore msg delete <name>"
      Then "<message>" is deleted

      Examples:
        | name | message |
        | 1    | One     |
        | -1   | Three   |
        | -2   | Two     |
        | last | Three   |

    Scenario: A reply counts as one message, however many tools it used
      Given ada called two tools in its reply to "Hello"
      When the user runs "shore msg delete -2"
      Then "Hello" is deleted

    Scenario Outline: There is no message in that place
      Given the thread has 3 messages
      When the user runs "shore msg delete <name>"
      Then the command fails and says <why>

      Examples:
        | name | why                                                |
        | 4    | that the thread has 3 messages                     |
        | 0    | that 1 is the first message and -1 is the last one |
