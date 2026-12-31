Feature: Attachments
  The user can send files of any kind with a message. The model is shown a
  picture; any other file is left for the character to open with its tools.
  Shore works from its own copy of each file, which it keeps in the image cache.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: The model is shown a picture and told where to find any other file

    Scenario: The user sends a picture
      When the user sends "Which lamp is this?" with the picture "lamp.png"
      Then the model is sent the picture ahead of the user's words
      And it is told where Shore's copy is, so that ada can use the file in a command

    Scenario: The user sends another kind of file
      When the user sends "Please read this" with the file "notes.md"
      Then the model is sent the name of the file and where Shore's copy is, but not what it says
      And ada can read the copy with a command

    Scenario Outline: Which files are pictures
      When the user attaches <file>
      Then Shore takes it as <kind>

      Examples:
        | file                                        | kind         |
        | a PNG, JPEG, GIF or WebP picture            | a picture    |
        | a PNG picture whose name is just "scan"     | a picture    |
        | an SVG drawing, a PDF, a sound or a video   | another file |
        | a picture so large that Shore can't open it | another file |

    Scenario: Two pictures have the same name
      Given the user has sent a picture named "lamp.png"
      When the user sends a different picture that is also named "lamp.png"
      Then each message keeps its own picture

    Scenario: Shore's copy is gone
      Given Shore has removed its copy of a picture that the user sent, to make room for others
      When the user sends their next message
      Then the model is told, where the picture was, that it is no longer kept

  Rule: A message is sent with all its files or not at all

    Scenario: A large file takes a while
      Given the user has sent a message with a large file, which is still on its way
      When the whole file has arrived
      Then the message is kept in the thread, and ada starts to write a reply

    Scenario Outline: A file doesn't arrive
      Given the user has sent a message with the file "film.mkv"
      When <trouble>
      Then the message isn't kept
      And the user is told that the upload of "film.mkv" failed, and why

      Examples:
        | trouble                                     |
        | the connection is lost partway through it   |
        | nothing more of it has arrived for a minute |

    Scenario: A file can't be read
      Given there is no file "lamp.png"
      When the user runs "shore msg send --attach lamp.png 'Which lamp is this?'"
      Then the command fails and says which file it can't read, and why
      And nothing is sent

    Scenario: The message never follows its files
      Given a file has been uploaded for a message that was then never sent
      When a day has passed
      Then Shore deletes the file

  Rule: A message takes up to 16 files, and each has to fit in the image cache or be at most 20 MiB

    Scenario: The user attaches 17 files
      When the user runs "shore msg send" with 17 files to attach
      Then the command fails and says that 16 is the most
      And nothing is sent

    Scenario Outline: The size of a file
      Given daemon.image_cache_bytes is <cache>
      When the user sends a message with a file of <size>
      Then <outcome>

      Examples:
        | cache   | size    | outcome                                                   |
        | not set | 500 MiB | the file is taken                                         |
        | not set | 600 MiB | Shore refuses because the image cache can't hold the file |
        | 1000    | 20 MiB  | the file is taken                                         |
