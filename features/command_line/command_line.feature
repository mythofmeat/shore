Feature: The command line
  The command line is the program "shore". It does its work by asking a daemon,
  on the same computer or on another one. A daemon registers its address on the
  computer it runs on, so that the command line can find it there. What each
  command does is said with its subject; here is what they have in common.

  Rule: The command line finds the daemon by itself

    Scenario Outline: The daemon that a command goes to
      Given "--addr" says <option>, SHORE_ADDR says <variable> and "default_address" in "client.toml" says <default>
      And <how many> registered on this computer
      When the user runs a command
      Then the command goes to <daemon>

      Examples:
        | option  | variable | default | how many      | daemon                    |
        | "attic" | "cellar" | "shed"  | one daemon is | the one on "attic"        |
        | nothing | "cellar" | "shed"  | one daemon is | the one on "cellar"       |
        | nothing | nothing  | "shed"  | one daemon is | the one on "shed"         |
        | nothing | nothing  | nothing | one daemon is | the one on this computer  |
        | nothing | nothing  | nothing | no daemon is  | the one at 127.0.0.1:7340 |

    Scenario: Two daemons run on this computer
      Given two daemons are registered on this computer, and no address is set
      When the user runs a command
      Then the command fails, names both daemons and says how to choose one

    Scenario Outline: An address can be short
      When the user runs "shore --addr <address> status"
      Then the command goes to "<daemon>"

      Examples:
        | address               | daemon                |
        | my-server             | http://my-server:7340 |
        | my-server:9000        | http://my-server:9000 |
        | https://shore.example | https://shore.example |

    Scenario: The first daemon that the user signs in to
      Given there is no "client.toml" yet
      When the user runs "shore sign-in my-server"
      Then commands without an address go to the daemon on "my-server" from then on

    Scenario: No daemon answers
      Given Shore is not running
      When the user runs "shore status"
      Then the command fails and says which address it tried

  Rule: A shell can have a character and a thread of its own

    Background:
      Given Shore has the characters "ada" and "bea", and bea has the threads "Garden" and "Roof"
      And in one shell SHORE_CHARACTER is "bea" and SHORE_THREAD is "roof"

    Scenario Outline: Where a command in that shell goes
      When the user runs "<command>" there
      Then the message goes to bea's thread "<thread>"

      Examples:
        | command                        | thread |
        | shore msg send Hello           | roof   |
        | shore -t garden msg send Hello | garden |

    Scenario: The user chooses another character in that shell
      When the user runs "shore character use ada" there
      Then commands in other shells go to ada from then on
      But the user is told that this shell goes on with bea until SHORE_CHARACTER is unset

  Rule: What a command prints suits the one who reads it

    Scenario Outline: When the output has colour
      Given <where> gets the output, and <variables>
      When the user runs a command
      Then the output is <printed>

      Examples:
        | where      | variables                               | printed        |
        | a terminal | neither NO_COLOR nor FORCE_COLOR is set | in colour      |
        | a pipe     | neither NO_COLOR nor FORCE_COLOR is set | without colour |
        | a pipe     | FORCE_COLOR is set                      | in colour      |
        | a terminal | NO_COLOR and FORCE_COLOR are both set   | without colour |

    Scenario: What went wrong with a command stays out of its output
      Given the output of a command goes into a file
      When the command fails, or has a warning about how it ran
      Then that is written to standard error, and the file doesn't have it

    Scenario: The problems that a command was asked to find are its output
      Given the output of "shore config check" goes into a file
      When it finds a problem in the config
      Then the file names that problem

    Scenario: The reader of a pipe has seen enough
      When the user runs "shore log | head -1"
      Then the first line is printed, and the command line says nothing about the closed pipe

  Rule: The exit status says how a command ended

    Scenario Outline: The exit status of a command
      When <what happens>
      Then the exit status is <status>

      Examples:
        | what happens                                      | status |
        | a command does what it was asked                  | 0      |
        | the user asks for the help of a command           | 0      |
        | the user stops a reply with Ctrl+C                | 0      |
        | a command can't reach the daemon                  | 1      |
        | Shore refuses what a command asks for             | 1      |
        | a reply ends with an error                        | 1      |
        | a command is given an option that it doesn't have | 2      |

  Rule: A mistake is answered with what to type instead

    Scenario Outline: A command that isn't quite right
      When the user runs "<typed>"
      Then the command fails and suggests "<instead>"

      Examples:
        | typed                     | instead                        |
        | shore thread garden       | shore thread use garden        |
        | shore character bea       | shore character use bea        |
        | shore provider openrouter | shore provider show openrouter |
        | shore thread list         | shore thread                   |

    Scenario: An option that the command doesn't have
      When the user runs "shore devices --loud"
      Then the command fails, names the option and shows how the command is used

    Scenario: A value that the option doesn't take
      When the user runs "shore log --role narrator"
      Then the command fails and lists the roles that there are

  Rule: The command line and the daemon can be of different versions

    Scenario Outline: The user asks for the versions
      Given the command line isn't signed in, and <which> is the older one
      When the user runs "shore --version"
      Then it prints both versions and says to upgrade <what>

      Examples:
        | which            | what             |
        | the daemon       | the daemon       |
        | the command line | the command line |

    Scenario: The command line can't read an answer
      Given the daemon is of another version
      When it answers a command in a form that the command line doesn't know
      Then the command fails and says which of the two to upgrade

  Rule: The command line explains itself

    Scenario: No command is given
      When the user runs "shore"
      Then it lists its commands, in groups by what they are for

    Scenario: The user asks for help in the middle of a command
      When the user runs "shore msg send Hello --help"
      Then the help of "shore msg send" is printed, with its options and examples
      And nothing is sent

    Scenario Outline: The user presses Tab
      Given the character "ada", and a shell that has loaded what "shore completions" prints for it
      When the user types "<typed>" and presses Tab
      Then the shell offers <offered>

      Examples:
        | typed               | offered                           |
        | shore co            | the commands that begin with "co" |
        | shore character use | the characters                    |
        | shore thread use    | ada's threads                     |
        | shore model use     | the models                        |
        | shore config set    | the names of the settings         |

    Scenario: The user presses Tab while the daemon can't be reached
      Given Shore is not running
      When the user types "shore thread use" and presses Tab
      Then the shell offers the options of the command, and shows no error
