Feature: Running shell commands
  The bash tool lets a character run shell commands. Its workspace is the folder
  of files it keeps, and is where a command runs unless it asks for another.
  This is about Shore's own bash. Claude Code and agy bring one of their own,
  which has a feature of its own.

  Background:
    Given the character "ada"
    And ada has the bash tool, which Shore runs itself

  Rule: Every command gets a fresh shell in the workspace

    Scenario: A command runs in the workspace
      When ada runs "pwd"
      Then the result has the path of ada's workspace

    Scenario Outline: A command can name the folder it runs in
      Given ada's workspace has the folder "notes"
      When ada runs "pwd" with the folder given as <folder>
      Then the result has the path of <ran in>

      Examples:
        | folder           | ran in                     |
        | "notes"          | "notes" in ada's workspace |
        | an absolute path | the folder at that path    |

    Scenario: Nothing one command sets up is there for the next
      Given ada has run "cd notes; BED=3"
      When ada runs "pwd; echo $BED"
      Then the command runs in the workspace again
      And BED is empty

    Scenario: A command that asks for input gets none
      When ada runs a command that reads its standard input
      Then the command finds its input closed instead of waiting

  Rule: The result says how the command ended and what it printed

    Scenario: A failing command still gives back what it printed
      When ada runs a command that prints "Bed 3 is dry" and exits with status 2
      Then the result says that it exited with status 2, and in which folder
      And the result has "Bed 3 is dry"
      And the model gets the result as an error

    Scenario: A failure early in a pipeline fails the command
      When ada runs "cat missing.txt | sort"
      Then the command exits with the status of "cat"

    Scenario Outline: A command that can't be run is refused
      When ada runs <command>
      Then Shore refuses because <reason>

      Examples:
        | command                                     | reason                          |
        | a command of nothing but spaces             | the command is blank            |
        | a command with a NUL byte                   | a command can't have a NUL byte |
        | a command in a folder with a NUL byte in it | a folder can't have a NUL byte  |

    Scenario: Output past a mebibyte is dropped while the command runs on
      When ada runs a command that prints 3 MiB
      Then only the first mebibyte is kept, and the result says that the rest was cut
      And the command runs to its end

  Rule: A command knows whose it is

    Scenario: A commit made in a command is the character's
      When ada commits a file with git in a command
      Then the commit's author is "ada", with the address "ada@shore.local"

    Scenario: A command can find the workspace
      When ada runs "echo $SHORE_WORKSPACE_DIR" in the folder "notes"
      Then the result has the path of ada's workspace

  Rule: Stopping a command stops everything it started

    Scenario Outline: A command is stopped with the processes it started
      Given ada is running a command that has started another program
      When <event>
      Then the command and the program are stopped

      Examples:
        | event                              |
        | the command reaches its time limit |
        | the user stops the reply           |

  Rule: A command that changes a prompt file has the prompt reloaded

    Background:
      Given ada's system prompt includes the workspace file "SOUL.md"

    Scenario: The result says that a changed prompt file will be reloaded
      When ada runs a command that changes "SOUL.md"
      Then the result says that "SOUL.md" is queued to be reloaded into the prompt

    Scenario: A prompt file changed before a command timed out is still reloaded
      When ada runs a command that changes "SOUL.md" and then runs past its time limit
      Then "SOUL.md" is queued to be reloaded into the prompt

    Scenario: Changing any other file reloads nothing
      When ada runs a command that changes "notes/beds.md"
      Then the result says nothing about the prompt
