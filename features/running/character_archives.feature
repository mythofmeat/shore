Feature: Moving one character
  "shore export" saves one character as a single file, an archive, and
  "shore import" makes the character from it again, on the same Shore or on
  another one. The web client can do both as well.

  Rule: An archive holds one character, whole

    Background:
      Given the character "ada"

    Scenario: What is in it
      Given another character, "bea"
      When the user runs "shore export ada"
      Then "ada.shore.tar" is written in the folder where the command ran
      And it has ada's config, workspace, threads, projects, reminders and pictures
      And it has ada's archived segments and the record of its calls and their cost
      And it has nothing of bea

    Scenario: No character is named
      Given the user has chosen ada
      When the user runs "shore export"
      Then "ada.shore.tar" is written

    Scenario: The character goes on as before
      When the user has exported ada
      Then ada is still there, with everything it had

    Scenario: Recordings of the raw calls stay behind
      Given Shore records what is sent to the providers
      When the user exports ada
      Then the archive has no recording of a call

  Rule: An export never writes over a file and never leaves half of one

    Background:
      Given the character "ada"

    Scenario: The file is already there
      Given there is a file "ada.shore.tar"
      When the user runs "shore export ada"
      Then the command fails and the file is as it was

    Scenario: The download breaks off
      When the download breaks off while the user runs "shore export ada"
      Then the command fails
      And there is no file "ada.shore.tar"

  Rule: An import makes a new character and never changes one that is there

    Scenario: The character comes back
      Given Shore has no character "ada"
      When the user runs "shore import ada.shore.tar"
      Then Shore has ada, with the threads, the workspace and the pictures from the archive
      And ada can be talked to without a restart

    Scenario Outline: Something of that name is in the way
      Given <what is there>
      When the user imports an archive of ada
      Then Shore refuses, and what is there stays as it is

      Examples:
        | what is there                                        |
        | Shore has a character "ada"                          |
        | ada was removed by hand, but its data is still there |

    Scenario: An import that fails is undone
      Given Shore has no character "ada"
      When an import of ada fails, because the disk is full or for another reason
      Then nothing of ada is left behind

    Scenario Outline: An archive that can't be trusted
      Given an archive that <problem>
      When the user imports it
      Then Shore refuses and says why
      And no character is made

      Examples:
        | problem                                       |
        | isn't an archive from Shore                   |
        | has a file that would land outside its folder |
        | gives its character a name that can't be used |

    Scenario Outline: The character's tools run as a user of its own
      Given the config sets "tools.user" to "ada-tools", and Shore has no character "ada"
      And SHORE_WORKSPACE_DIR names a folder, in which the folder "ada" <state>
      When the user imports an archive of ada with files in its workspace
      Then <result>

      Examples:
        | state         | result                                                          |
        | is empty      | the workspace is filled as that user                            |
        | doesn't exist | Shore refuses, and says to make the folder first                |
        | has files     | Shore refuses, because it never writes over a character's files |

    Scenario: The workspace of such a character goes in its config folder
      Given the config sets "tools.user" to "ada-tools", and SHORE_WORKSPACE_DIR isn't set
      And the user has made an empty workspace for ada in its config folder, where there is nothing else
      When the user imports an archive of ada with files in its workspace
      Then the workspace is filled as that user, though Shore already counts the folder as a character

  Rule: An archive waits on the daemon only for a short time, for whoever made it

    Scenario: It is collected once
      Given the command line has asked for an export
      When it has downloaded the archive
      Then the daemon removes its copy

    Scenario: Nobody collects it
      Given an export that isn't downloaded
      When it has waited for 15 minutes
      Then the daemon removes it

    Scenario: Another device asks for it
      Given an export that was made from one device
      When another device asks for that download
      Then it isn't given

  Rule: The web client can take archives up to a limit

    Scenario Outline: What is too large for the browser
      Given an archive of <size>
      When the user tries to import it in the web client
      Then it is refused, because it is too large for the browser

      Examples:
        | size                                     |
        | more than 64 MiB                         |
        | 10 MiB that unpacks to more than 256 MiB |
        | more than 20,000 files and folders       |

    Scenario Outline: The daemon restarts in between
      Given the user is signed in to the web client, and <state>
      When the daemon restarts
      Then the web client says that <news>

      Examples:
        | state                            | news                                           |
        | an export is being made          | it failed, and has to be made again            |
        | a finished export waits for them | its file is gone, and has to be made again     |
        | an archive is being imported     | it isn't known whether the import went through |

    Scenario: One at a time
      Given an export is being made in the web client
      When the user starts an import in the web client
      Then Shore refuses, because only one export or import runs in the browser at a time
