Feature: Reading files and folders
  The read tool shows a character a text file a page at a time, or lists a
  folder. A path starts at the character's workspace, and can lead out of it as
  in a shell. On Claude Code and agy the program's own file reader answers
  instead, for the files the character may read.

  Background:
    Given the character "ada"
    And ada has the read tool

  Rule: Text is shown a page of numbered lines at a time

    Scenario: A short file is shown whole
      Given "beds.md" in ada's workspace has 12 lines
      When ada reads "beds.md"
      Then the result has lines 1 to 12, each with its number
      And the result says that the file ended

    Scenario: A long file is read page by page
      Given "log.txt" in ada's workspace has 5,000 short lines
      When ada reads "log.txt"
      Then the result has the first 2,000 lines
      And the result says to go on from line 2,001

    Scenario: A page starts and ends where it is asked to
      Given "log.txt" in ada's workspace has 5,000 short lines
      When ada reads 20 lines of "log.txt" from line 40
      Then the result has lines 40 to 59
      And the result says to go on from line 60

    Scenario: A page holds no more than a tool result can
      Given a file in ada's workspace has 2,000 lines of 100 characters each
      And the limit on tool results is 50,000 characters
      When ada reads the file
      Then the result ends before 50,000 characters and says from which line to go on

    Scenario: A line of more than 2,000 characters is cut
      Given a file in ada's workspace has a line of 30,000 characters
      When ada reads the file
      Then the result has the line's first 2,000 characters and says that it was cut

    Scenario Outline: A read that finds no lines says why
      When ada reads <file>
      Then the result says that <answer>

      Examples:
        | file                                    | answer                    |
        | an empty file                           | the file is empty         |
        | a file of 12 lines, starting at line 20 | the file ends before that |

    Scenario Outline: A file that can't be shown as text is refused
      When ada reads <file>
      Then Shore refuses because <reason>

      Examples:
        | file                         | reason                         |
        | a file with a NUL byte in it | binary files aren't supported  |
        | a text file that isn't UTF-8 | the text isn't UTF-8           |
        | a named pipe                 | only regular files can be read |

  Rule: A file that isn't at its path is looked for by name in the workspace

    Scenario: The one file of that name is read
      Given ada's workspace has only one "beds.md", in the folder "garden"
      When ada reads "beds.md"
      Then the result has "garden/beds.md" and says where it was found

    Scenario: A name that fits nothing offers close names
      Given ada's workspace has "garden/beds.md" and no "bed.md"
      When ada reads "bed.md"
      Then Shore refuses because nothing has that name, and offers "garden/beds.md" by its link

    Scenario: A path outside the workspace is taken as it is
      Given ada's workspace has the file "beds.md"
      When ada reads "../beds.md", which isn't there
      Then Shore refuses because there is no such file

  Rule: A folder is listed as a tree

    Scenario: The tree is in name order and counts what is hidden
      Given the folder "garden" has the folder "plans" and the files "beds.md" and ".draft"
      And "garden/roof.md" is a symbolic link to "../roof.md"
      When ada reads "garden/"
      Then the result lists "beds.md", "plans" with what is in it, and "roof.md" with where it points
      And the result says how many folders and files it lists, and that one is hidden

    Scenario: A long listing is cut
      Given the folder "photos" has 3,000 files with short names
      When ada reads "photos/"
      Then the result lists 2,000 of them and says that it was cut there

    Scenario: A name that a folder shares with a file means the file unless it ends in a slash
      Given ada's workspace has the folder "garden" and the file "notes/garden.md"
      When ada reads "garden"
      Then the result has "notes/garden.md" and says that "garden/" would list the folder

  Rule: Claude Code and agy read files with their own reader, within what the character may read

    Scenario: The program's reader is refused a file the character may not read
      Given ada's tools run as a user of its own
      And ada's model is on a provider that reads files itself
      When ada reads a file that its user can't read
      Then Shore refuses because the file can't be read, before the program opens it
