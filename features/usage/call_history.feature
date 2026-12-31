Feature: The history of calls
  Shore keeps what it sent to a model and what came back, call by call, so that
  the user can find out later what a model was really told. "shore trace" shows
  the calls, and which replies and keys have failed. What Shore does otherwise
  is in the daemon's log.

  Background:
    Given the character "ada"

  Rule: The user can look up what was sent to a model and what it answered

    Scenario Outline: The latest calls are listed
      Given 50 calls have been made for ada
      When the user runs "<command>"
      Then the command lists <calls>, each with its type, model, tokens, duration and size
      And the latest call comes last

      Examples:
        | command                | calls             |
        | shore trace calls      | the last 20 calls |
        | shore trace calls -n 5 | the last 5 calls  |
        | shore trace calls -n 0 | all 50 calls      |

    Scenario: Only one type of call is listed
      When the user runs "shore trace calls --call-type wake"
      Then the command lists the last 20 calls that woke ada

    Scenario: One call is shown with its request and response
      Given call 7 was made for ada
      When the user runs "shore trace calls 7"
      Then the command shows the request and the response, with long ones cut short
      And it lists the HTTP exchanges with the provider, by address, status and duration

    Scenario Outline: More of a call is shown when it is asked for
      Given call 7 was made for ada
      When the user runs "shore trace calls 7 <option>"
      Then the command shows <more>

      Examples:
        | option             | more                                                          |
        | --json             | the request and the response in full                          |
        | --wire             | the bodies of the HTTP exchanges too                          |
        | --diff             | what changed in the request since the call before it of ada's |
        | --diff --against 3 | what changed in the request since call 3                      |

    Scenario Outline: A call that can't be shown
      Given ada's first call was call 1, and there is no call 99
      When the user runs "<command>"
      Then the command fails and says that there is no <missing>

      Examples:
        | command                    | missing                         |
        | shore trace calls 99       | call 99                         |
        | shore trace calls 1 --diff | earlier call to compare it with |

    Scenario: A call that failed is kept with its error
      Given the model can't be reached
      When the user sends ada a message
      Then the call is in the history with what was sent and the error that ended it

  Rule: The history holds no keys, and only its owner can read it

    Scenario: The key of a provider is left out
      When a call is made with the user's API key
      Then the request is kept without the key
      And the headers that carry credentials are kept as "[redacted]"

    Scenario: The history is private to the user the daemon runs as
      When Shore starts for the first time
      Then "captures.db" in the cache folder can be read only by the user that the daemon runs as

    Scenario: A picture is not kept with the call
      When the user sends ada a photo
      Then the call is kept with a reference in place of the photo

    Scenario: A very long request is cut
      When a request of more than 32 MiB is sent
      Then the first 32 MiB of it are kept, with a note of how much that is

  Rule: Calls are kept for 30 days, unless what they were about is removed sooner

    Scenario: A call turns 30 days old
      Given a call was made more than 30 days ago
      When Shore starts, or a day has passed since it last looked for old calls
      Then the call is removed from the history

    Scenario: A turn is purged from a thread
      Given ada has the threads "Garden" and "Roof"
      When the user purges a turn from "Garden"
      Then the calls of that turn and every later call in "Garden" are removed from the history
      And the calls in "Roof" stay

    Scenario: A character is deleted, and its calls with it
      When the user deletes ada
      Then every call that was made for ada is removed from the history

  Rule: What went wrong with a reply can be looked up until the daemon restarts

    Scenario Outline: A reply or a wake fails
      Given <what> in the thread "Garden" has failed because the provider refused the request
      When the user runs "shore trace errors"
      Then the command lists a <kind> of ada's in "Garden", with when it failed and what the provider said

      Examples:
        | what                  | kind  |
        | a reply of ada's      | reply |
        | a wake for a reminder | wake  |

    Scenario: A key was refused and the next one used
      Given the provider refused the first key for a reply, and Shore went on with the second
      When the user runs "shore trace errors"
      Then the command says when that was, which keys they were and why the first was given up

    Scenario: The daemon restarts after replies went wrong
      Given one reply has failed, and another had to change keys
      When the daemon restarts
      Then "shore trace errors" says nothing of either

  Rule: The log says what Shore is doing, and for which thread

    Scenario: Something is logged while a character is replying
      When a warning is logged while ada is replying in the thread "Garden"
      Then the line in the log names ada and "Garden"

    Scenario Outline: The user chooses how much is logged
      Given SHORE_LOG_LEVEL is <level>
      When Shore starts
      Then the log has <lines>

      Examples:
        | level   | lines                                            |
        | not set | errors, warnings and information                 |
        | debug   | everything                                       |
        | error   | errors only                                      |
        | loud    | what it has when not set, and a warning about it |

    Scenario: The log is written for a program to read
      Given SHORE_LOG_FORMAT is json
      When something is logged while ada is replying in the thread "Garden"
      Then the line is a JSON object with the time, the level, the character, the thread and the message
