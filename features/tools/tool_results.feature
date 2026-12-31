Feature: What comes back from a tool
  A tool's result goes back to the model as text, with any pictures it holds.
  Shore limits how long a call may take, how much of a result the model gets
  and how many pictures. The same limits hold for every tool that Shore runs
  itself; bash and the file readers of Claude Code and agy have their own. The
  config can give each tool limits of its own.

  Background:
    Given the character "ada"

  Rule: A tool call may take five minutes unless the config says otherwise

    Scenario Outline: The time limit is set for every tool or for one
      Given the config sets <setting>
      When ada runs a command
      Then the command may take <limit>

      Examples:
        | setting                        | limit               |
        | no time limit                  | 5 minutes           |
        | timeout = "10m" in [tools]     | 10 minutes          |
        | timeout = "1h" in [tools.bash] | 1 hour              |
        | timeout = "0s" in [tools]      | as long as it needs |

    Scenario: A call that runs out of time is stopped and says so
      Given the time limit for bash is 90 seconds
      And ada is running a command that has printed "Bed 3" and is still running
      When 90 seconds have passed since the command started
      Then the command is stopped
      And the model is told that the call timed out after 90 seconds, and gets "Bed 3"

    Scenario: A call that ends as it is being stopped keeps its result
      Given a tool is still running at its time limit
      When the tool finishes within the two seconds it is given to stop
      Then the model gets its result

    Scenario: A call that may still be running says so
      Given a tool is still running at its time limit
      When the tool doesn't stop within two seconds
      Then the model is told that the call timed out and may still be running

  Rule: A long result is cut from the middle

    Scenario: The start and the end of a long result are kept
      Given the limit on tool results is 50,000 characters
      When a tool answers with 200,000 characters
      Then the model gets about the first 30,000 and the last 20,000, cut at line breaks where it can be
      And a note where the rest was says how many characters are left out

    Scenario Outline: The size limit is set for every tool or for one
      Given the config sets <setting>
      When a command prints 200,000 characters
      Then the model gets <result>

      Examples:
        | setting                                  | result                 |
        | no size limit                            | at most 50,000 of them |
        | max_result_chars = 10000 in [tools]      | at most 10,000 of them |
        | max_result_chars = 90000 in [tools.bash] | at most 90,000 of them |
        | max_result_chars = 0 in [tools]          | all of them            |

  Rule: A failed call goes back to the model as an error

    Scenario: The model learns why a call failed and goes on
      Given ada is writing a reply
      When the model reads a file that isn't there
      Then the model gets an error saying that the file isn't there
      And the reply goes on

  Rule: The pictures of a result go to the model up to a limit

    Scenario: A result sends up to 20 pictures
      When a tool answers with 21 pictures
      Then the model is sent the first 20
      And the result names the last and says that it was left out

    Scenario Outline: The bytes of pictures in one result are limited
      Given the config has:
        """
        [tools]
        max_inline_image_bytes = <limit>
        """
      When a tool answers with two pictures of 500,000 bytes each once made ready for the model
      Then the model is sent <pictures>

      Examples:
        | limit   | pictures                              |
        | 5242880 | both                                  |
        | 999999  | the first, and the name of the second |
        | 0       | no picture, and the names of both     |

    Scenario: A picture that can't be made ready for the model fails the call
      When a tool answers with a picture that Shore can't make ready for the model
      Then the model gets the result as an error that names the picture and says why it wasn't sent

  Rule: The user sees the pictures a tool gives

    Scenario: A picture from an outside tool is kept
      When a tool of an MCP server answers with a picture
      Then the picture is shown with the call in the thread
      And the result tells the model where the picture is saved

    Scenario: A picture ada reads in its workspace is shown from there
      Given ada's workspace has "photos/roof.png"
      When ada reads "photos/roof.png"
      Then the picture is shown with the call in the thread
      And no copy of it is saved

    Scenario: The saved pictures unused for longest make room for new ones
      Given the pictures saved for all characters fill the space the config allows them, 512 MiB by default
      When a tool's picture is saved
      Then the pictures unused for longest are removed until the rest fit
      And no picture used in the last hour is removed
