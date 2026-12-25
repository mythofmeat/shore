Feature: Links to workspace files
  A character can name a file in its workspace with a link instead of a path:
  "[[beds]]" means the file called beds, wherever it is. Shore's own read tool
  takes links, and so do the files of a project. In Markdown, "![[roof]]" shows
  a picture of that name.

  Background:
    Given the character "ada"
    And ada has the read tool, which Shore runs itself

  Rule: A link names a file by its name, wherever it is

    Scenario Outline: The name matches exactly, with or without its extension
      Given ada's workspace has the file "garden/beds.md"
      When ada reads "<link>"
      Then <outcome>

      Examples:
        | link               | outcome                            |
        | [[beds]]           | the result has "garden/beds.md"    |
        | [[beds.md]]        | the result has "garden/beds.md"    |
        | [[beds#Bed 3]]     | the result has "garden/beds.md"    |
        | [[beds\|the beds]] | the result has "garden/beds.md"    |
        | [[Beds]]           | Shore refuses because nothing fits |

    Scenario Outline: Folders in a link narrow it down
      Given ada's workspace has the files "garden/beds.md", "garden/old/beds.md" and "house/beds.md"
      When ada reads "<link>"
      Then the result has "<file>"

      Examples:
        | link             | file               |
        | [[old/beds]]     | garden/old/beds.md |
        | [[/garden/beds]] | garden/beds.md     |
        | [[house/beds]]   | house/beds.md      |

    Scenario: A text file is meant before a picture of the same name
      Given ada's workspace has the files "garden/roof.md" and "photos/roof.png"
      When ada reads "[[roof]]"
      Then the result has "garden/roof.md"

  Rule: A link to a folder gives its INDEX.md

    Scenario: The index is followed by a listing of the folder
      Given ada's workspace has the folder "garden" with an "INDEX.md"
      When ada reads "[[garden/]]"
      Then the result has "garden/INDEX.md", then a listing of "garden"

    Scenario: A folder without an index is listed
      Given ada's workspace has the folder "garden" without an "INDEX.md"
      When ada reads "[[garden/]]"
      Then the result is a listing of "garden"

  Rule: A link that doesn't name one file is refused with a way on

    Scenario: Several files fit
      Given ada's workspace has the files "garden/beds.md" and "house/beds.md"
      When ada reads "[[beds]]"
      Then Shore refuses because two files fit
      And it names each by the shortest link that means only that file

    Scenario: No file fits
      Given ada's workspace has the file "garden/beds.md"
      When ada reads "[[bedz]]"
      Then Shore refuses because nothing fits, and offers "[[beds]]"

    Scenario: At most five near names are offered, nearest first
      Given ada's workspace has eight files whose names are close to "harbour"
      When ada reads "[[harbour]]", which names none of them
      Then Shore refuses and offers the five nearest, nearest first

  Rule: Some files are never found by a link

    Scenario Outline: Git's own files, hidden notes and other worktrees are left out
      Given the only file of its name is <file>
      When ada reads a link to it by name
      Then Shore <answer>

      Examples:
        | file                                              | answer                       |
        | in the workspace's ".git" folder                  | refuses because nothing fits |
        | a note in the hidden folder ".drafts"             | refuses because nothing fits |
        | in another git worktree kept inside the workspace | refuses because nothing fits |
        | in a git submodule                                | reads it                     |

  Rule: A picture link in Markdown shows a picture

    Scenario: The picture is sent with the text
      Given "garden.md" has "![[roof]]" on a line and ada's workspace has "photos/roof.png"
      When ada reads "garden.md"
      Then the model is sent "photos/roof.png" after that line

    Scenario: A picture link to a file that isn't a picture is told of
      Given "garden.md" has "![[beds]]" and ada's workspace has "garden/beds.md" and "photos/beds.png"
      When ada reads "garden.md"
      Then the result says that "garden/beds.md" isn't a picture, and offers "![[beds.png]]"

  Rule: The user picks a project's files from a list of those that could be in a prompt

    Scenario: The list leaves out pictures, videos, hidden files and what is outside the workspace
      Given ada's workspace has "beds.md", "roof.png", "roof.mp4", ".env" and a symbolic link to a file outside it
      When the user clicks Add file for a project of ada's in the web client
      Then the list has only "beds.md"
