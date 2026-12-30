Feature: Tools on Claude Code and agy
  Claude Code and agy are programs that run a model with a bash and a file reader
  of their own. A character whose model is on one of them has its commands run
  and its files opened by the program, and every other tool run by Shore. The
  provider can be told to use Shore's bash instead.

  Background:
    Given the character "ada"

  Rule: The program runs commands and opens files itself, and Shore runs every other tool

    Scenario Outline: A tool of the program's own is shown like any other
      Given ada's model is on <provider>
      When ada <does something>
      Then <program> does that with a tool of its own, in ada's workspace
      And the thread has a call of <tool>, with what came of it

      Examples:
        | provider     | does something | program     | tool |
        | claude_agent | runs a command | Claude Code | bash |
        | claude_agent | reads a file   | Claude Code | read |
        | agy          | runs a command | agy         | bash |
        | agy          | reads a file   | agy         | read |

    Scenario Outline: A call that Claude Code doesn't run is shown with the reason
      Given ada's model is on claude_agent
      When ada makes a call that <isn't run>
      Then the thread has the call, with the reason as its result
      And the reply goes on

      Examples:
        | isn't run                                   |
        | is one more than max_tool_rounds allows     |
        | is of a tool that ada doesn't have          |
        | Claude Code turns down by a rule of its own |

    Scenario Outline: Any other tool on Claude Code or agy is run by Shore
      Given ada's model is on <provider>, and ada has the tools of an MCP server
      When ada calls one of those tools
      Then Shore runs the call, and <program> hands the result to the model

      Examples:
        | provider     | program     |
        | claude_agent | Claude Code |
        | agy          | agy         |

    Scenario Outline: The program still opens files when Shore runs bash
      Given ada's model is on <provider>, which is told to use Shore's bash
      When ada reads a file
      Then <program> opens it with its own reader

      Examples:
        | provider     | program     |
        | claude_agent | Claude Code |
        | agy          | agy         |

    Scenario Outline: The other tools that the program brings are not for the character
      Given ada's model is on <provider>
      When the model calls another tool of <program>'s own, such as its web search
      Then the tool isn't run, and the reply goes on

      Examples:
        | provider     | program     |
        | claude_agent | Claude Code |
        | agy          | agy         |

    Scenario Outline: A command run by the program gets little of the daemon's environment
      Given ada's model is on <provider>
      And the daemon's environment has a secret "API_KEY" and a setting "GARDEN_ZONE"
      And ada's config has pass_env = ["GARDEN_ZONE"] under [tools]
      When ada runs "env"
      Then the result has GARDEN_ZONE, and the daemon's PATH and HOME, but not API_KEY

      Examples:
        | provider     |
        | claude_agent |
        | agy          |

  Rule: Shore decides on each call, and the user isn't asked

    Scenario Outline: A call that Shore refuses is never run by the program
      Given ada's model is on <provider>
      When Shore refuses a command of ada's
      Then <program> doesn't run it
      And the model is told why, and goes on with the reply

      Examples:
        | provider     | program     |
        | claude_agent | Claude Code |
        | agy          | agy         |

    Scenario Outline: The user isn't asked whether a command may run
      Given ada's model is on <provider>
      When ada runs a command that <does something>
      Then the command is run without a question to the user

      Examples:
        | provider     | does something                    |
        | claude_agent | writes a file                     |
        | claude_agent | deletes files, whichever they are |
        | agy          | writes a file                     |
        | agy          | deletes files, whichever they are |

    Scenario: A background command is refused on Claude Code
      Given ada's model is on claude_agent
      When ada asks for a command to be run in the background
      Then the command isn't run, and the model is told that bash has no such option

    Scenario: agy puts a long command in the background
      Given ada's model is on agy, and agy has put a command of ada's in the background
      When ada makes another call
      Then that call starts at once, without waiting for the command
      And the thread has both calls in the order they were made, each with what came of it

  Rule: A reply that may use no more tools still ends with an answer

    Scenario Outline: The program's own tools count toward max_tool_rounds
      Given ada's model is on <provider>, and has max_tool_rounds = 3
      When the model asks for another command after <three rounds> in one reply
      Then the command isn't run, and the model is told to answer with what it has
      And the reply ends with that answer

      Examples:
        | provider     | three rounds                             |
        | claude_agent | three rounds of calls                    |
        | agy          | three calls, which count as a round each |

    Scenario: A plan limit is reached while ada uses tools on Claude Code
      Given ada's model is on claude_agent
      And the config stops every call to Claude once 50% of the 5-hour window is used
      When the window passes 50% in the middle of a reply
      Then no more tools are run for that reply, and the model is told of the limit
      And the model can still finish the reply

  Rule: Each program has limits of its own, whatever the config says

    Scenario Outline: The most that the model gets of one result
      Given ada's model is on <provider>
      And the config has max_result_chars = 0 in [tools], so that there is no limit
      When a tool that Shore runs answers with 1,000,000 characters
      Then the model gets no more than <size> of the result

      Examples:
        | provider     | size               |
        | claude_agent | 240,000 characters |
        | agy          | 9,000 bytes        |

    Scenario Outline: A command on Claude Code prints more than the model may get
      Given ada's model is on claude_agent, and max_result_chars in [tools.bash] is <set>
      When ada runs a command that prints more than <kept> characters
      Then the model gets only the start of it, and the path of a file that has the whole

      Examples:
        | set     | kept    |
        | 1000    | 4,000   |
        | not set | 50,000  |
        | 1000000 | 128,000 |

    Scenario: A command on Claude Code with no time limit may take a day
      Given ada's model is on claude_agent, and the config sets timeout = "0s" in [tools.bash]
      When ada runs a command
      Then Claude Code stops the command if it is still running after a day

    Scenario: A large picture reaches the model on agy as a preview
      Given ada's model is on agy
      When a tool that Shore runs answers with a picture of 500,000 bytes
      Then the model is shown a preview of at most 9,000 bytes
      And it is told that it can open the whole picture from a file

    Scenario Outline: A reply on agy opens at most 10 MB of pictures, sound, video and PDFs
      Given ada's model is on agy
      And ada has opened a file of <first> in a reply
      When ada reads a picture of <second> in the same reply
      Then <outcome>

      Examples:
        | first | second | outcome                                                           |
        | 6 MB  | 4 MB   | the model is shown it                                             |
        | 6 MB  | 5 MB   | Shore refuses because the reply would have opened more than 10 MB |
