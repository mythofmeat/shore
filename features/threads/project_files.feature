Feature: Project files
  The files of a project are part of the system prompt of every thread in it, so
  the character has read them before the user says anything. An entry can also be
  a shell command, which puts what the command prints in the prompt.

  Background:
    Given the character "ada"
    And ada has a project "House"

  Rule: Files and the output of commands are shown in the prompt in the order they are listed

    Scenario: A project has a file and a command
      Given the files of "House" are "plan.md" and "!date"
      When the user sends the first message in a new thread in "House"
      Then the thread's system prompt holds the text of "plan.md", and after it what the command printed

    Scenario Outline: What can be listed
      When the user adds "<entry>" to the files of "House"
      Then the project has the file "<listed as>"

      Examples:
        | entry          | listed as             |
        | notes/plan.md  | notes/plan.md         |
        | [[lighthouse]] | stories/lighthouse.md |
        | [[world/]]     | world/INDEX.md        |
        | ! git log      | !git log              |

    Scenario: The same file is listed twice
      When the user sets the files of "House" to "plan.md", "costs.md" and "plan.md"
      Then the project has the files "plan.md" and "costs.md", in that order

  Rule: Files that can't be shown are refused, and then nothing changes

    Scenario Outline: One file can't be used
      When the user adds <a file> to the files of "House"
      Then Shore refuses and says what is wrong with it

      Examples:
        | a file                                      |
        | a file that is not in the workspace         |
        | a file outside the workspace                |
        | a folder                                    |
        | a picture                                   |
        | a file that is not text                     |
        | a file of more than 32 KB                   |
        | a file whose name starts with "!"           |
        | a file that is already part of ada's prompt |
        | a "!" with no command after it              |
        | a command of more than one line             |

    Scenario: Several files can't be used
      Given "House" has the file "plan.md"
      When the user sets its files to one that is missing, one that is a picture and "costs.md"
      Then Shore names both problems at once
      And "House" still has only the file "plan.md"

    Scenario Outline: There is a limit to what a project can hold
      When the user sets the files of "House" to <too much>
      Then Shore refuses and says what the limit is

      Examples:
        | too much                         |
        | 21 files                         |
        | files of more than 128 KB in all |

  Rule: A command runs in the workspace when the prompt is made

    Scenario: The command reads the character's own files
      Given the files of "House" are "!grep -c done tasks.md"
      When the user sends the first message in a new thread in "House"
      Then the command runs in ada's workspace, and can read ada's chat logs

    Scenario Outline: The command prints nothing useful
      Given "House" has a command that <does this>
      When the user sends the first message in a new thread in "House"
      Then the prompt says under the command that <what happened>

      Examples:
        | does this                           | what happened                    |
        | exits with status 3                 | it exited with status 3          |
        | prints nothing                      | there was no output              |
        | is killed                           | it was killed                    |
        | runs for longer than the time limit | it timed out, and after how long |

    Scenario: A character without bash adds a command
      Given ada does not have bash
      When ada adds a command to the files of "House"
      Then Shore refuses because commands need bash
      And the commands that the user added stay, and still run

  Rule: The thread keeps the text it was given until its prompt is refreshed

    Scenario: A file changes while the thread is in use
      Given "House" has the file "plan.md", and ada has a thread "Garden" in it with messages
      When the file "plan.md" is changed
      Then the next message in "Garden" is sent with the text the file had before
      And a new thread in "House" gets the text it has now

    Scenario: A refresh reads the files and runs the commands again
      Given "House" has a file and a command, and ada has a thread "Garden" in it with messages
      When the prompt of "Garden" is refreshed
      Then the file is read again and the command is run again

    Scenario: The file is gone by then
      Given "House" has the file "plan.md", which has been deleted from the workspace
      When the prompt of a thread in "House" is refreshed
      Then the prompt says that "plan.md" is empty or missing

    Scenario: The files have grown
      Given the files of "House" have grown to more than 128 KB together
      When the user sends the first message in a new thread in "House"
      Then the prompt holds the files up to that size, with the one that goes past it cut
      And it tells ada which file to read for the rest, and which files were left out
