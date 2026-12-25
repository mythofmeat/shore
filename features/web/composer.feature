Feature: The message box
  The message box is where the user writes to the open thread. It takes words
  and files of any kind, sends them as one message, and stops a reply that is
  on its way. On a computer it is ready to type in as soon as a thread opens.

  Background:
    Given the web client is open on the character "ada"
    And the thread "Garden" is open

  Rule: Enter sends the message, unless the user wants it for new lines

    Scenario Outline: What Enter does
      Given the user has typed a message on <device>, with "Enter sends" <setting>
      When the user presses <keys>
      Then <result>

      Examples:
        | device     | setting    | keys        | result              |
        | a computer | on         | Enter       | the message is sent |
        | a computer | on         | Shift+Enter | a new line begins   |
        | a computer | turned off | Enter       | a new line begins   |
        | a computer | turned off | Ctrl+Enter  | the message is sent |
        | a phone    | on         | Enter       | a new line begins   |

  Rule: A message can be sent when there is something to send and Shore can take it

    Scenario Outline: Nothing can be sent
      Given <state>
      When the user looks at the message box
      Then the Send button can't be pressed

      Examples:
        | state                                     |
        | the message box has no words and no files |
        | the web client has no connection to Shore |
        | Shore is stopped                          |

    Scenario: A file is enough
      Given the user has attached a picture and typed nothing
      When the user presses Send
      Then the picture is sent without words

    Scenario: Shore does not take the message
      Given the thread "Garden" is full
      When the user sends a message
      Then the message is back in the message box, and the user is told why it was not sent

  Rule: The next message waits until the reply is finished or stopped

    Scenario: Sending during a reply
      Given ada is writing a reply
      When the user types a message and presses Enter
      Then the message is not sent and stays in the message box
      And the user is told to wait for the reply or to stop it

    Scenario Outline: Stopping a reply from the message box
      Given ada is writing a reply
      When the user presses <stop>
      Then the reply is stopped
      And what the user has typed in the meantime is still in the message box

      Examples:
        | stop                         |
        | Stop, which has Send's place |
        | Esc in the message box       |

    Scenario: Stopping a reply without a connection
      Given ada is writing a reply, and the computer has just woken from sleep
      When the user presses Stop
      Then the user is told that the reply was not stopped, and to try again shortly

  Rule: Files of any kind can go with a message

    Scenario Outline: Ways to attach files
      When the user <way>
      Then the files are shown with the message box, each with a way to take it off again

      Examples:
        | way                                  |
        | chooses files with the attach button |
        | pastes files into the message box    |
        | drops files anywhere on the page     |

    Scenario: More files than a message can have
      Given the user has attached 10 files
      When the user attaches 7 more at once
      Then none of the 7 is attached
      And the user is told that a message can have at most 16

    Scenario: Files go up apart from the message
      When the user sends a message with a large file
      Then the message is in the thread at once and says how much of the file has been uploaded
      And the message box is empty for the next message

    Scenario: Stopping an upload
      Given a file is being uploaded with the user's message
      When the user presses Stop
      Then the message and its files are back in the message box

  Rule: An empty message box has keys for what was said last

    Scenario Outline: Keys in an empty message box
      Given the message box is empty, and ada's last reply shows the second of its 3 responses
      When the user presses <key>
      Then <result>

      Examples:
        | key       | result                                    |
        | Up        | the user's last message opens for editing |
        | Alt+Left  | the first of the responses is shown       |
        | Alt+Right | the third of the responses is shown       |

    Scenario: The same keys once something is typed
      Given the user has typed "Hello"
      When the user presses Up
      Then the caret moves, and no message opens

  Rule: Words from the thread can be quoted in the next message

    Scenario: Quoting part of a message
      Given the user has typed "You said"
      When the user selects words in one of the messages and presses Quote
      Then the words are added as a quote below "You said", with the caret after them

    Scenario: Words from more than one message
      When the user selects words that run across two messages
      Then no Quote button is offered

  Rule: The user can write with the editor they are used to

    Scenario: Turning on Vim mode
      Given the user has turned on "Vim mode"
      When the user opens a thread on a computer
      Then the message box takes Vim's keys, in insert mode at first

    Scenario Outline: Esc in Vim mode
      Given the user has turned on "Vim mode" and is in <state>
      When the user presses Esc
      Then <result>

      Examples:
        | state                                | result                            |
        | insert mode                          | the message box is in normal mode |
        | normal mode while ada is replying    | the reply is stopped              |
        | normal mode with no reply on its way | the last message is selected      |

    Scenario: Writing in an editor of the user's own
      Given the user is in an app that can open their text editor, such as the desktop app
      When the user presses Ctrl+G
      Then what is in the message box opens in that editor
      And each time the user saves there, the message box has the new words

  Rule: The user can tell the character something without asking for a reply

    Scenario: Adding a system message from the palette
      When the user chooses Add system message in the palette and writes one
      Then the message is added to the thread as a system message
      And ada is not asked to reply
