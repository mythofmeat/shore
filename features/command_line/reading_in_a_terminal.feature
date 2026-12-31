Feature: Reading a conversation in a terminal
  "shore msg send" and "shore msg regen" print the reply that they ask for.
  "shore log" prints what the thread already has, counted in turns: a turn is
  a message of the user's with everything the character did to answer it.

  Background:
    Given the character "ada"

  Rule: A reply is printed while it is being written

    Scenario: The user sends a message from a terminal
      When the user runs "shore msg send Hello" in a terminal
      Then ada's reply is printed as it is written, with its thinking and its tool calls
      And a line below it tells the model, the tokens and the time that it took

    Scenario: The user waits for the first word
      Given the user has run "shore msg send Hello" in a terminal
      When ada hasn't written anything yet
      Then a line tells for how long ada has been at it
      And that line is gone once the reply begins

    Scenario Outline: The user asks for less
      When the user runs "shore msg send <option> Hello"
      Then <printed>

      Examples:
        | option        | printed                                                            |
        | --no-thinking | the thinking is left out                                           |
        | --no-tools    | the tool calls and their results are left out                      |
        | --quiet       | the waiting line and the line below the reply are left out         |
        | --content     | only the words of the reply are printed                            |
        | --json        | one JSON object with the reply is printed when the reply has ended |

    Scenario: The reply goes into a file
      When the user runs "shore msg send Hello > reply.txt"
      Then the file has the reply
      But the line with the model, the tokens and the time is written to standard error

    Scenario Outline: The character looks at a picture before it answers
      Given the user has run "shore msg send 'Is the lamp lit?'" in <terminal>
      When ada reads the picture "lamp.png" to answer
      Then <what the user sees>

      Examples:
        | terminal                          | what the user sees                   |
        | kitty, Ghostty or iTerm2          | the picture is drawn in the terminal |
        | a terminal that can't draw        | a line names the picture             |
        | any of them, with SHORE_IMAGES=no | a line names the picture             |

  Rule: "shore log" prints what is in the thread

    Scenario: A long thread
      Given ada's thread has 100 turns since it was last compacted
      When the user runs "shore log"
      Then the latest 64 turns are printed, each message with who wrote it and when
      And the first line says that the thread has 100 turns, and that the last 64 are shown

    Scenario Outline: The user asks for something else
      When the user runs "shore log <option>"
      Then <what is printed>

      Examples:
        | option           | what is printed                                                                    |
        | -n 5             | the latest 5 turns are printed                                                     |
        | -2               | the message before the last one is printed, and nothing else                       |
        | --all            | the latest turns of all of ada's threads are printed, each message with its thread |
        | --role character | only ada's messages are printed                                                    |
        | --reasoning      | the thinking is printed too                                                        |
        | --tools          | the tool calls and their results are printed too                                   |

  Rule: The user can follow a thread from a terminal

    Scenario: Something new is written
      Given "shore log --follow" is running on the thread "Garden"
      When the user sends a message in "Garden" from the web client
      Then the terminal prints the message, and ada's reply as it is written

    Scenario: The daemon stops while a terminal follows
      Given "shore log --follow" is running
      When the daemon stops
      Then the command ends without an error

    Scenario: Another program follows
      When a script runs "shore log --follow --json"
      Then it gets a line of JSON with what the thread has, and another for each thing that happens after
